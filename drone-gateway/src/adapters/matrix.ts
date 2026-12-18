import { logger } from '../logger.js';
import { BasicMarkdownRenderer } from '../markdown.js';
import {
  DEFAULT_MAX_CHUNK_CHARS,
  DEFAULT_MAX_TOTAL_CHARS,
  splitMessage,
} from '../split-message.js';
import { MessageTooLargeError } from '../errors.js';
import type { ICreateClientOpts } from 'matrix-js-sdk/lib/client.js';
import { RoomEvent } from 'matrix-js-sdk';
import { openGatewayDb, migrateGatewayStateToAdapterKey } from '../store/db.js';
import { SqliteCryptoStore } from '../store/sqlite-crypto-store.js';
import { SqliteSyncStore } from '../store/sqlite-sync-store.js';
import {
  createContextSnapshotStore,
  createOutboundLedger,
  createScheduledWakeupStore,
  type ContextSnapshotStore,
  type OutboundLedgerHandle,
  type ScheduledWakeupStore,
} from '../store/gateway-state-store.js';
import type { GatewayDatabase } from '../store/db.js';
import type { IRoomTimelineData } from 'matrix-js-sdk/lib/models/event-timeline-set.js';
import type {
  DroneServiceAdapter,
  AdapterMessage,
  MarkdownRenderer,
  MediaConfig,
} from '../types.js';
import {
  DEFAULT_MAX_TURN_IMAGES,
  DEFAULT_MEDIA_MAX_BYTES,
} from '../image-cap.js';
import {
  OrderedEmitter,
  MediaTooLargeError,
  appendNotice,
  attachmentMarker,
  classifyAttachment,
  downloadFailureNotice,
  encryptedNotice,
  fetchImageBytes,
  tooLargeNotice,
  type AttachmentClassification,
  type MediaFetch,
  type MatrixContentLike,
  type MediaResponse,
} from './matrix-media.js';

// matrix-js-sdk types (imported dynamically to avoid hard dependency)
type MatrixClient = import('matrix-js-sdk').MatrixClient;
type MatrixEvent = import('matrix-js-sdk').MatrixEvent;
type Room = import('matrix-js-sdk').Room;

/**
 * How long a single Matrix `m.typing` notification stays live, in ms. Matrix
 * expires the indicator after this window, so the engine refreshes on a shorter
 * interval (see TYPING_REFRESH_MS in engine.ts). One generous value beats the
 * old 5 s flash that expired long before a 30-60 s turn ended.
 */
const TYPING_TIMEOUT_MS = 30_000;

function isOversizeMatrixError(err: unknown): boolean {
  if (typeof err !== 'object' || err === null) return false;
  const candidate = err as { httpStatus?: unknown; errcode?: unknown };
  return candidate.httpStatus === 413 || candidate.errcode === 'M_TOO_LARGE';
}

function oversizeDetails(err: unknown): {
  code?: string;
  message?: string;
} {
  const candidate = err as {
    errcode?: unknown;
    data?: { error?: unknown };
    message?: unknown;
  };
  const code =
    typeof candidate.errcode === 'string' ? candidate.errcode : undefined;
  const upstream = candidate.data?.error ?? candidate.message;
  const message = typeof upstream === 'string' ? upstream : undefined;
  return { code, message };
}

/**
 * Configuration for the Matrix service adapter.
 */
export interface MatrixAdapterConfig {
  homeserverUrl: string;
  accessToken: string;
  userId: string;
  deviceId?: string;
  /** Optional allowlist of room IDs to listen in. DMs are always included. */
  rooms?: string[];
  /**
   * Optional path for the persistent sync store.
   *
   * When set, a SQLite database is created at this path (parent directories
   * are created as needed) and used as the sync store (room timelines, sync
   * token), so the bot survives restarts without re-syncing. The same
   * database also backs the legacy-crypto store, which matrix-js-sdk only
   * consults to migrate a device that previously used legacy crypto.
   *
   * When unset, the SDK uses an in-memory sync store (everything is lost on
   * restart).
   *
   * NOTE: this path does NOT persist Rust-crypto E2EE keys. See
   * {@link MatrixAdapterConfig.encryption}.
   */
  dataPath?: string;
  /**
   * Whether to initialize end-to-end encryption (Rust crypto).
   *
   * Defaults to `false`. On a headless Node host the SDK's Rust-crypto store
   * selection would otherwise reach for the browser-only `indexedDB` global
   * and abort the process inside the WASM module — an abort that JavaScript
   * `try`/`catch` cannot intercept. Encryption is therefore opt-in.
   *
   * When `true`, crypto is initialized on the in-memory Rust-crypto store
   * (`useIndexedDB: false`). E2EE then works, but the keys are NOT durable:
   * they are lost on restart. A SQLite-backed, Node-viable Rust-crypto store
   * is future work.
   */
  encryption?: boolean;
  /**
   * Maximum characters (UTF-16 code units) per outbound message. Longer text
   * is split into multiple messages at paragraph or line breaks, each marked
   * ` (n/m)`. A gateway-wide ceiling (100,000 characters) truncates and marks
   * the tail when even the full split would exceed it. Defaults to 20000
   * (headroom under the typical Synapse 64 KB event size cap). Set to 0 to
   * disable splitting.
   */
  maxMessageChars?: number;
  /**
   * Inbound media settings. The loader always supplies a complete block; the
   * adapter fills defaults itself so direct construction (tests) still works.
   */
  media?: MediaConfig;
}

/**
 * MatrixServiceAdapter connects to a Matrix homeserver via matrix-js-sdk.
 *
 * It listens for messages in configured rooms and DMs, translates them to
 * AdapterMessage format, and sends responses back with markdown→HTML
 * rendering, read receipts, and typing notifications.
 *
 * DM detection: a room with exactly 2 joined members is treated as a DM.
 * DM conversationId format: "dm:@peer:server"
 * Room conversationId format: the room ID (e.g. "!abc:matrix.org")
 */
export class MatrixServiceAdapter implements DroneServiceAdapter {
  readonly id: string;
  readonly type = 'matrix' as const;

  private config: MatrixAdapterConfig;
  private markdownRenderer: MarkdownRenderer;
  private client: MatrixClient | null = null;
  private msgHandler: ((msg: AdapterMessage) => void) | null = null;
  private started = false;
  private db: GatewayDatabase | null = null;
  private readonly media: MediaConfig;
  private readonly mediaFetch: MediaFetch;
  private readonly emitter: OrderedEmitter<AdapterMessage>;
  snapshotStore?: ContextSnapshotStore;
  outboundLedger?: OutboundLedgerHandle;
  wakeupStore?: ScheduledWakeupStore;

  /**
   * Track the last event per conversation for read receipts.
   * Map<conversationId, { roomId: string; event: MatrixEvent }>
   */
  private lastEvent: Map<string, { roomId: string; event: MatrixEvent }> =
    new Map();

  constructor(
    id: string,
    config: Record<string, unknown>,
    markdownRenderer?: MarkdownRenderer,
    mediaFetch?: MediaFetch
  ) {
    this.id = id;
    this.config = config as unknown as MatrixAdapterConfig;
    this.markdownRenderer = markdownRenderer ?? new BasicMarkdownRenderer();
    this.media = {
      enabled: this.config.media?.enabled ?? false,
      maxBytes: this.config.media?.maxBytes ?? DEFAULT_MEDIA_MAX_BYTES,
      maxImages: this.config.media?.maxImages ?? DEFAULT_MAX_TURN_IMAGES,
    };
    this.mediaFetch = mediaFetch ?? (mxcUrl => this.defaultMediaFetch(mxcUrl));
    this.emitter = new OrderedEmitter<AdapterMessage>(msg => {
      this.msgHandler?.(msg);
    });
  }

  onMessage(handler: (message: AdapterMessage) => void): void {
    this.msgHandler = handler;
  }

  async start(): Promise<void> {
    if (this.started) return;

    const { createClient } = await import('matrix-js-sdk');

    const {
      homeserverUrl,
      accessToken,
      userId,
      deviceId,
      dataPath,
      encryption,
    } = this.config;

    if (!homeserverUrl || !accessToken || !userId) {
      throw new Error(
        'Matrix adapter requires homeserverUrl, accessToken, and userId'
      );
    }

    logger.info(
      { adapterId: this.id, homeserverUrl, userId },
      'Starting Matrix adapter'
    );

    // Build client options
    const clientOpts: ICreateClientOpts = {
      baseUrl: homeserverUrl,
      accessToken,
      userId,
      deviceId: deviceId || 'drone-gateway',
    };

    // If dataPath is provided, use SQLite-backed stores for persistence
    if (dataPath) {
      logger.info(
        { adapterId: this.id, dataPath },
        'Opening SQLite database for persistent sync store'
      );
      this.db = openGatewayDb(dataPath);
      migrateGatewayStateToAdapterKey(this.db, this.id);
      clientOpts.store = new SqliteSyncStore(this.db);
      clientOpts.cryptoStore = new SqliteCryptoStore(this.db);
      this.snapshotStore = createContextSnapshotStore(this.db, this.id);
      this.outboundLedger = createOutboundLedger(this.db, this.id);
      this.wakeupStore = createScheduledWakeupStore(this.db, this.id);
    }

    // Create the Matrix client
    const client = createClient(clientOpts);
    this.client = client;

    // Initialize crypto only when E2EE is explicitly requested. The SDK's
    // default store selection reaches for the browser-only `indexedDB` global
    // and aborts the process inside the WASM module otherwise — an abort that
    // `try`/`catch` cannot intercept.
    if (encryption) {
      await this.initCryptoForNode(client);
      logger.info(
        'Matrix E2EE enabled — crypto initialized on the in-memory store; ' +
          'keys are NOT persisted and are lost on restart'
      );
    } else {
      logger.info(
        'Matrix E2EE disabled (encryption is not true) — skipping crypto initialization'
      );
    }

    // Listen for timeline events
    this.client.on(
      RoomEvent.Timeline,
      (
        event: MatrixEvent,
        room: Room | undefined,
        toStartOfTimeline: boolean | undefined,
        removed: boolean,
        data: IRoomTimelineData
      ) => {
        this.onTimelineEvent(event, room, toStartOfTimeline, removed, data);
      }
    );

    // Start syncing
    await this.client.startClient({ initialSyncLimit: 10 });
    this.started = true;

    logger.info({ adapterId: this.id }, 'Matrix adapter started and syncing');
  }

  /**
   * Initialize Rust crypto on a store that works on a headless Node host.
   *
   * `useIndexedDB: false` selects the SDK's in-memory store. The SDK default
   * (an IndexedDB store) is browser-only: on Node the WASM module reads a null
   * `indexedDB` global and aborts the process — an abort no `try`/`catch` can
   * intercept. A failure here is surfaced as a descriptive error, never a
   * silent downgrade and never a panic.
   */
  private async initCryptoForNode(client: MatrixClient): Promise<void> {
    try {
      await client.initRustCrypto({ useIndexedDB: false });
    } catch (cryptoErr) {
      const detail =
        cryptoErr instanceof Error ? cryptoErr.message : String(cryptoErr);
      throw new Error(
        'Matrix crypto initialization failed. E2EE is requested ' +
          '(encryption=true) but the Rust-crypto stack could not start. ' +
          'The in-memory store is used, so keys are never persisted. ' +
          `Underlying error: ${detail}`,
        { cause: cryptoErr }
      );
    }
  }

  private onTimelineEvent(
    event: MatrixEvent,
    room: Room | undefined,
    toStartOfTimeline: boolean | undefined,
    removed: boolean,
    data: IRoomTimelineData
  ): void {
    // Only live events are new input. Backlog (toStartOfTimeline), replayed
    // cached sync (/sync from the persistent store, data.liveEvent=false),
    // redactions (removed), and non-message events must all be ignored —
    // otherwise a restart re-dispatches historical commands and their replies
    // answer unrelated later messages.
    if (removed || !data?.liveEvent) return;
    if (event.getType() !== 'm.room.message') return;

    const sender = event.getSender();
    if (!sender || sender === this.config.userId) return;

    const content = event.getContent();
    const body: string = (content?.body as string) || '';
    // An attachment alone still starts a turn (D8): only a message with
    // neither body text nor an attachable image is dropped.
    const attachment = this.media.enabled
      ? classifyAttachment((content ?? {}) as MatrixContentLike)
      : undefined;
    const attachable = attachment?.kind === 'image';
    const hasNotice = attachment?.kind === 'encrypted';
    if (!body && !attachable && !hasNotice) return;

    const mentionIds = (
      content?.['m.mentions'] as { user_ids?: string[] } | undefined
    )?.user_ids;
    const mentionsBot = Array.isArray(mentionIds)
      ? mentionIds.includes(this.config.userId)
      : false;

    if (!room) return;

    const roomId = room.roomId;
    // An explicitly configured room is always a room, even if it currently
    // has only two members. Without this, a two-member room (for example a
    // bot + operator "Council" room) is misread as a DM and delivered as
    // `dm:<sender>`, which no room-keyed conversation file matches — so the
    // message falls through to the wildcard and is silently discarded.
    const configuredRooms = this.config.rooms;
    const isConfiguredRoom =
      Array.isArray(configuredRooms) && configuredRooms.includes(roomId);
    const joinedCount = room.getJoinedMemberCount();
    const isDM = !isConfiguredRoom && joinedCount <= 2;

    // Apply allowlist: if rooms[] is set, only process listed rooms + DMs.
    // (A configured room is always processed, so this never drops it.)
    if (!isDM && Array.isArray(configuredRooms) && configuredRooms.length > 0) {
      if (!configuredRooms.includes(roomId)) return;
    }

    const conversationId = isDM ? `dm:${sender}` : roomId;

    // Get sender display name
    const member = room.getMember(sender);
    const senderName = member?.name || member?.rawDisplayName || sender;

    // Store last event for read receipts
    this.lastEvent.set(conversationId, {
      roomId,
      event,
    });

    const base: AdapterMessage = {
      adapterId: this.id,
      conversationId,
      conversationName: room.name || undefined,
      text: body,
      senderId: sender,
      senderName,
      conversationKind: isDM ? 'dm' : 'room',
      platformRef: event.getId(),
      mentionsBot,
    };

    if (hasNotice) {
      base.text = appendNotice(base.text, encryptedNotice());
    }

    // With media disabled there is nothing to fetch and no ordering hazard, so
    // emit synchronously exactly as before. With media enabled, enqueue on the
    // per-conversation tail so a slow download cannot let a later message jump
    // ahead of an earlier one (D14).
    if (!this.media.enabled) {
      this.msgHandler?.(base);
      return;
    }
    this.emitter.push(conversationId, () =>
      this.enrichWithMedia(base, attachment)
    );
  }

  /**
   * Resolve an event's attachment and return the message ready to emit. The
   * E2EE and oversize notices are already folded into `text` by the caller or
   * here; a download failure appends its own notice. Never throws: a media
   * failure degrades to a text turn rather than dropping the message.
   */
  private async enrichWithMedia(
    base: AdapterMessage,
    attachment: AttachmentClassification | undefined
  ): Promise<AdapterMessage> {
    if (attachment?.kind !== 'image') return base;

    const { maxBytes } = this.media;
    if (
      maxBytes > 0 &&
      attachment.size !== undefined &&
      attachment.size > maxBytes
    ) {
      return {
        ...base,
        text: appendNotice(
          base.text,
          tooLargeNotice(attachment.size, maxBytes)
        ),
      };
    }

    try {
      const { data, bytes } = await fetchImageBytes(
        this.mediaFetch,
        attachment.mxcUrl,
        maxBytes
      );
      return {
        ...base,
        text: appendNotice(
          base.text,
          attachmentMarker(1, attachment.mimeType, bytes)
        ),
        images: [{ mimeType: attachment.mimeType, data }],
      };
    } catch (err) {
      const reason =
        err instanceof MediaTooLargeError
          ? `exceeds ${maxBytes} bytes`
          : err instanceof Error
            ? err.message
            : String(err);
      logger.warn(
        { adapterId: this.id, err },
        'Inbound image download failed; continuing as a text turn'
      );
      return {
        ...base,
        text: appendNotice(base.text, downloadFailureNotice(reason)),
      };
    }
  }

  /** Convert an `mxc://` URI to an authenticated HTTP download URL. */
  private mxcUrlFor(mxcUrl: string): string {
    const url = this.client?.mxcUrlToHttp(
      mxcUrl,
      undefined,
      undefined,
      undefined,
      false,
      true,
      true
    );
    if (!url) throw new Error('could not resolve media URL');
    return url;
  }

  /** Default byte fetch: the SDK's authenticated fetch, falling back to global. */
  private async defaultMediaFetch(mxcUrl: string): Promise<MediaResponse> {
    const url = this.mxcUrlFor(mxcUrl);
    const response = this.client?.http?.fetch(url);
    if (!response) throw new Error('Matrix client not started');
    return response;
  }

  async sendMessage(
    conversationId: string,
    text: string
  ): Promise<string | undefined> {
    if (!this.client) {
      throw new Error('Matrix adapter not started');
    }

    // Resolve the target room for this conversation
    const target = this.resolveTarget(conversationId);
    if (!target) {
      logger.warn(
        { conversationId },
        'Cannot send message: unknown conversation'
      );
      return;
    }

    const { roomId } = target;

    // Split BEFORE rendering so an HTML tag never breaks mid-chunk.
    const maxChars = this.config.maxMessageChars ?? DEFAULT_MAX_CHUNK_CHARS;
    const chunks =
      maxChars > 0
        ? splitMessage(text, {
            maxChunkChars: maxChars,
            maxTotalChars: DEFAULT_MAX_TOTAL_CHARS,
          })
        : [text];

    // Send each chunk rendered; the last event id is the message's ref.
    let eventId: string | undefined;
    try {
      for (const chunk of chunks) {
        const rendered = this.markdownRenderer.render(chunk);
        if (rendered.formattedBody) {
          const res = await this.client.sendHtmlMessage(
            roomId,
            rendered.body,
            rendered.formattedBody
          );
          eventId = res?.event_id;
        } else {
          const res = await this.client.sendMessage(roomId, {
            body: rendered.body,
            msgtype: 'm.text' as never,
          });
          eventId = res?.event_id;
        }
      }
    } catch (err) {
      if (isOversizeMatrixError(err)) {
        const { code, message } = oversizeDetails(err);
        throw new MessageTooLargeError(this.id, conversationId, code, message);
      }
      throw err;
    }

    return eventId;
  }

  /**
   * Split outbound text the way {@link MatrixServiceAdapter.sendMessage}
   * sends it, so the engine can pair per-chunk platform refs with the chunk
   * texts in the outbound ledger. Returns `[text]` when splitting is
   * disabled.
   */
  splitOutbound(text: string): string[] {
    const maxChars = this.config.maxMessageChars ?? DEFAULT_MAX_CHUNK_CHARS;
    if (maxChars <= 0) return [text];
    return splitMessage(text, {
      maxChunkChars: maxChars,
      maxTotalChars: DEFAULT_MAX_TOTAL_CHARS,
    });
  }

  /**
   * Set or clear the typing indicator for a conversation.
   *
   * Typing is an ephemeral `m.typing` event, not an `m.room.message`, so it can
   * never re-enter the inbound path and cannot create a multi-bot loop.
   * Best-effort: a failure here is cosmetic and must never fail a turn.
   */
  async setTyping(conversationId: string, on: boolean): Promise<void> {
    if (!this.client) return;
    const target = this.resolveTarget(conversationId);
    if (!target) return;
    try {
      // A generous timeout means the engine refreshes far less often than the
      // old 5 s flash, which expired long before a real 30-60 s turn ended.
      await this.client.sendTyping(
        target.roomId,
        on,
        on ? TYPING_TIMEOUT_MS : 0
      );
    } catch {
      // Best-effort
    }
  }

  /**
   * Advance the read receipt for a conversation.
   *
   * Prefers the caller-supplied `platformRef` — the exact inbound event being
   * processed — over `lastEvent`, which a rapid burst overwrites and which can
   * go stale across a reconnect. Best-effort, like {@link setTyping}.
   */
  async sendReadReceipt(
    conversationId: string,
    platformRef?: string
  ): Promise<void> {
    if (!this.client) return;
    const target = this.resolveTarget(conversationId);
    if (!target) return;
    try {
      const event = this.findEvent(conversationId, target.roomId, platformRef);
      if (event) await this.client.sendReadReceipt(event);
    } catch {
      // Best-effort
    }
  }

  /**
   * Locate the MatrixEvent to mark read: the live-timeline entry matching
   * `platformRef` when it is still in memory, else the last event observed for
   * the conversation. Null when neither is available.
   */
  private findEvent(
    conversationId: string,
    roomId: string,
    platformRef?: string
  ): MatrixEvent | null {
    if (platformRef && this.client) {
      const room = this.client.getRoom(roomId);
      const timeline = room?.getLiveTimeline().getEvents();
      if (timeline) {
        for (let i = timeline.length - 1; i >= 0; i--) {
          if (timeline[i].getId() === platformRef) return timeline[i];
        }
      }
    }
    return this.lastEvent.get(conversationId)?.event ?? null;
  }

  async stop(): Promise<void> {
    if (!this.started || !this.client) return;

    logger.info({ adapterId: this.id }, 'Stopping Matrix adapter');

    try {
      // Graceful stop: flush crypto/sync store and release handles
      // DO NOT delete dataPath — it must persist for E2EE decryption.
      this.client.stopClient();
    } catch (err) {
      logger.warn({ adapterId: this.id, err }, 'Error stopping Matrix client');
    }

    // Close the SQLite database
    if (this.db) {
      try {
        this.db.close();
        logger.info({ adapterId: this.id }, 'SQLite database closed');
      } catch (err) {
        logger.warn(
          { adapterId: this.id, err },
          'Error closing SQLite database'
        );
      }
      this.db = null;
    }

    this.snapshotStore = undefined;
    this.outboundLedger = undefined;
    this.wakeupStore = undefined;
    this.client = null;
    this.started = false;
    this.lastEvent.clear();
  }

  /**
   * Resolve a conversationId to a Matrix room.
   * For room conversations, the conversationId is the roomId.
   * For DM conversations (dm:@peer:server), we look up or create a DM room.
   */
  private resolveTarget(conversationId: string): { roomId: string } | null {
    if (!this.client) return null;

    // If it's a room ID (starts with !), use it directly
    if (conversationId.startsWith('!')) {
      return { roomId: conversationId };
    }

    // If it's a DM conversation (dm:@peer:server), find or create the DM room
    if (conversationId.startsWith('dm:')) {
      const peerId = conversationId.slice(3); // "dm:@peer:server" → "@peer:server"
      return this.resolveDmRoom(peerId);
    }

    return null;
  }

  /**
   * Find an existing DM room with the given peer, or create one.
   */
  private resolveDmRoom(peerId: string): { roomId: string } | null {
    if (!this.client) return null;

    // Look for an existing DM room with this peer
    const rooms = this.client.getRooms();
    for (const room of rooms) {
      if (room.getJoinedMemberCount() === 2) {
        const members = room.getJoinedMembers();
        const hasPeer = members.some(m => m.userId === peerId);
        if (hasPeer) {
          return { roomId: room.roomId };
        }
      }
    }

    // No existing DM room found — create one
    // Note: This is a simplified approach. In production, you'd use
    // createRoom with invite and set the DM tag.
    logger.info(
      { adapterId: this.id, peerId },
      'Creating new DM room with peer'
    );

    // For now, we log and return null — DM room creation requires
    // additional permissions and is best handled by the homeserver.
    // The user should ensure the bot is already in the DM room.
    logger.warn(
      { adapterId: this.id, peerId },
      'No existing DM room found. Ensure the bot user has been invited to the DM.'
    );
    return null;
  }
}

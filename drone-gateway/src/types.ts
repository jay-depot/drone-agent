import type { DroneImageContent } from 'drone-core';
import type {
  ContextSnapshotStore,
  OutboundLedgerHandle,
  ScheduledWakeupStore,
} from './store/gateway-state-store.js';

// === Service Adapter Interface ===

export interface DroneServiceAdapter {
  id: string;
  type: string; // "matrix", "telegram", "slack"
  start(): Promise<void>;
  stop(): Promise<void>;
  /** Returns the platform reference of the posted message, when the platform supplies one. */
  sendMessage(
    conversationId: string,
    text: string
  ): Promise<string | undefined>;
  /**
   * Set or clear the platform's "typing" indicator for a conversation.
   *
   * Called by the engine around a message turn so the indicator spans the
   * whole turn rather than the outbound send. MUST be best-effort: a failure
   * here is cosmetic and must never fail the turn. Absent = platform has no
   * typing concept (or the adapter does not implement it yet).
   */
  setTyping?(conversationId: string, on: boolean): Promise<void>;
  /**
   * Advance the read receipt for a conversation.
   *
   * `platformRef` is the exact inbound event being processed (see
   * {@link AdapterMessage.platformRef}); when absent the adapter falls back to
   * the most recent event it observed. Best-effort, like {@link setTyping}.
   */
  sendReadReceipt?(conversationId: string, platformRef?: string): Promise<void>;
  /**
   * Split outbound text the way this adapter sends it, so the engine can
   * pre-split injection text and record one outbound-ledger row per chunk.
   * Absent = no splitting (single send).
   */
  splitOutbound?(text: string): string[];
  onMessage(handler: (message: AdapterMessage) => void): void;
  /** Built when the adapter has a persistent DB; absent otherwise. */
  readonly snapshotStore?: ContextSnapshotStore;
  /** Built when the adapter has a persistent DB; absent otherwise. */
  readonly outboundLedger?: OutboundLedgerHandle;
  /** Built when the adapter has a persistent DB; absent otherwise. */
  readonly wakeupStore?: ScheduledWakeupStore;
}

export interface AdapterMessage {
  adapterId: string;
  conversationId: string;
  /**
   * Human-readable name of the conversation (the Matrix room name), stamped
   * by the adapter when the platform supplies one. Surfaces may surface it
   * to the agent so turns say "Council" rather than a raw room ID. Absent
   * when the platform has no name (or it is a DM the adapter chooses not to
   * name).
   */
  conversationName?: string;
  text: string;
  senderId?: string;
  senderName?: string;
  /**
   * Whether this conversation is a 1:1 DM or a multi-user room. Computed by the
   * adapter (it owns conversation routing); the gateway never inspects the id.
   */
  conversationKind: 'dm' | 'room';
  /**
   * Opaque adapter-stamped platform reference for this message (Matrix event
   * id). Echoed by surfaces; the seam a future reaction/reply feature targets.
   */
  platformRef?: string;
  /**
   * True when this inbound message `@`-mentions the gateway bot's own identity
   * (Matrix `m.mentions`). Adapter-stamped; surfaces treat it as opaque truth.
   */
  mentionsBot?: boolean;
  /**
   * Inbound image attachments fetched by the adapter and carried in-band as
   * base64. Adapter-stamped; surfaces treat them as opaque truth and never
   * fetch bytes themselves. Absent or empty means the turn had no images.
   */
  images?: DroneImageContent[];
}

// === Control Surface Interface ===

export interface DroneControlSurface {
  id: string;
  type: string; // "persona-assignment", "swarm-console", "mention-router", "discard"
  handleMessage(
    message: AdapterMessage
  ): Promise<{ response: string | null; handled: boolean }>;
  /**
   * Batch-eligible surfaces implement this. When present on a conversation's
   * sole surface, incoming messages are buffered and delivered here as one
   * ordered batch (see MessageBatcher). Absence = immediate per-message path.
   */
  handleBatch?(
    messages: AdapterMessage[]
  ): Promise<{ response: string | null; handled: boolean }>;
  /**
   * Called once by the engine at shutdown, after adapters stop. Implementations
   * must be idempotent and must not throw (the engine logs and swallows).
   */
  dispose?(): Promise<void>;
}

// === Control Surface Spec (per-conversation config) ===

/**
 * Describes a single control surface to instantiate for a conversation.
 * The engine creates a dedicated instance per conversation.
 */
export interface ControlSurfaceSpec {
  type: string; // "persona-assignment", "swarm-console", "mention-router", "discard"
  personaId?: string; // for persona-assignment
  config?: Record<string, unknown>; // future surface-specific options
}

// === Resolved Service Adapter (post-config-load) ===

/**
 * A fully resolved service adapter with its conversation routing table.
 * The adapter owns conversation routing — it determines the conversationId
 * for each incoming message. Control surfaces are instantiated per conversation
 * and never need to know whether they're in a DM, a room, or the wildcard.
 */
export interface ResolvedServiceAdapter {
  id: string;
  type: string;
  config: Record<string, unknown>;
  /**
   * Map of conversationId → resolved conversation.
   * Key "*" is the per-adapter wildcard catch-all, evaluated last.
   */
  conversations: Map<string, ResolvedConversation>;
}

/**
 * A conversation's control surface specs plus its optional sender allowlist.
 * When `allowedSenders` is set, the engine only dispatches to this
 * conversation for senders in the list; other senders fall through to the
 * wildcard. Unset means every sender is allowed.
 */
export interface ResolvedConversation {
  allowedSenders?: string[];
  surfaces: ControlSurfaceSpec[];
  /** Opt-in for outbound message injection from external processes. */
  injectionEnabled?: boolean;
}

// === Config Types ===

export type SpawnBackendType = 'local' | 'coordinator';
/**
 * Inbound media settings for a service adapter. `enabled` gates the whole
 * inbound-image path; `maxBytes` caps a single attachment's declared size
 * (`0` disables the cap); `maxImages` caps the images carried on one turn.
 */
export interface MediaConfig {
  /** Whether inbound image attachments are fetched and carried. Default false. */
  enabled: boolean;
  /** Per-attachment size cap in bytes, checked before download. `0` disables. */
  maxBytes: number;
  /** Per-turn image count cap. Default 20. */
  maxImages: number;
}


/**
 * Loopback control API for external-process message injection. Disabled by
 * default; when enabled and no token is set, loopback callers are trusted.
 */
export interface ControlApiConfig {
  enabled: boolean;
  host: string;
  port: number;
  token?: string;
}

/**
 * Per-surface bot-loop circuit breaker. Counts consecutive inbound bot
 * messages per (adapter, conversation); the message that would exceed
 * `maxConsecutiveBotTurns` is dropped, and any human message resets the count.
 */
export interface LoopGuardConfig {
  /** Whether the breaker is armed. Default true. */
  enabled?: boolean;
  /** The consecutive-bot-turn budget (K). Default 4. */
  maxConsecutiveBotTurns?: number;
  /** Extra bot sender ids to treat as bots (cross-host peers). Default []. */
  extraBotIds?: string[];
}

/**
 * Settings for the gateway's swarm extension node. Resolved only when
 * `coordinatorUrl` is set; `coordinatorUrl` presence is what enables the
 * extension, so this block carries tuning and identity only.
 */
export interface SwarmExtensionConfig {
  /** Extension id the coordinator keys the node on. */
  id: string;
  /** Human-readable name shown in the coordinator's extension list. */
  name: string;
  /** Directory for the node identity and TLS material. Absolute. */
  dataDir: string;
  /** Bounded timeout for coordinator HTTP requests, in ms. */
  requestTimeoutMs: number;
}

/**
 * Gateway configuration.
 *
 * The spawn backend is chosen per control surface and inferred: a surface that
 * sets `controlSurfaces[].config.targetBeaconId` spawns via the coordinator on
 * that beacon; any other spawning surface spawns locally.
 */
export interface GatewayConfig {
  coordinatorUrl: string;
  /** Present only when `coordinatorUrl` is set. */
  swarmExtension?: SwarmExtensionConfig;
  /**
   * Gateway-wide default inactivity timeout (ms) for spawning control surfaces.
   * The timer resets on any activity and on any new message, so it fires only
   * after that long with no activity at all. A surface-level
   * `config.lifecycle.idleTimeoutMs` overrides it; `0` disables.
   */
  idleTimeoutMs?: number;
  /**
   * Gateway-wide default batch debounce (ms) for batching control surfaces.
   * A surface-level `config.batch.debounceMs` overrides it; `0` disables the
   * debounce (flush on the next tick).
   */
  batch?: { debounceMs?: number };
  agentPath?: string; // path to drone-agent binary (local mode)
  controlApi?: ControlApiConfig;
  loopGuard?: LoopGuardConfig;
  serviceAdapters: ResolvedServiceAdapter[];
}

// === Markdown Renderer Interface ===

export interface RenderedMessage {
  body: string;
  formattedBody: string | null; // null if rendering failed (fallback to plain)
}

export interface MarkdownRenderer {
  render(md: string): RenderedMessage;
}

// === Spawn Backend Types ===

/**
 * Represents a persistent agent session managed by a SpawnBackend.
 * The session tracks the agent process and the conversation it serves.
 */
export interface SpawnSession {
  conversationId: string;
  /**
   * The adapter that owns this session (BUG-010). Two adapters can serve the
   * same conversation ID (e.g. two bot surfaces on one shared Matrix room);
   * spawn backends must key their state by adapter + conversation. Absent on
   * sessions created by callers that do not know their adapter — backends
   * then fall back to conversation-only keying.
   */
  adapterId?: string;
  personaId: string;
  processId: string; // opaque identifier for the backend
  startedAt: number;
  /** The beacon the spawn was placed on. Coordinator mode only. */
  targetBeaconId?: string;
  /**
   * The beacon's spawn-record id (the `spawns.id` row key). Coordinator mode
   * only. The terminate endpoint is keyed on THIS, not on `processId` (which
   * is the agentId and is used for message relay).
   */
  spawnId?: string;
  /** The working directory the spawn was placed with. Absent = mode default. */
  workingDir?: string;
}

export interface SpawnSessionOptions {
  /**
   * The adapter requesting the spawn (BUG-010). Stamped onto the resulting
   * `SpawnSession` so backend state can be keyed per adapter + conversation.
   */
  adapterId?: string;
  /** Beacon to spawn on. Required in coordinator mode. */
  targetBeaconId?: string;
  /**
   * Working directory for the spawned agent. Local mode uses it as the child
   * cwd; coordinator mode forwards it as the beacon's `config.workingDir`
   * (subject to the beacon's spawnRoots whitelist).
   */
  workingDir?: string;
  /**
   * Extension hint stamped onto the spawned agent, so the gateway can identify
   * the sessions it caused. Coordinator mode forwards it as
   * `config.extensionHint`; local mode appends `--extension-hint`.
   */
  extensionHint?: string;
}

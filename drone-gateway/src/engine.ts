import { logger } from './logger.js';
import type {
  DroneServiceAdapter,
  DroneControlSurface,
  AdapterMessage,
  GatewayConfig,
  ResolvedServiceAdapter,
  ControlSurfaceSpec,
} from './types.js';
import type { SpawnBackend } from './spawn-backend.js';
import { SpawnBackendRegistry } from './spawn-backend-registry.js';
import type { ScheduledWakeupStore } from './store/gateway-state-store.js';
import { ScheduleService } from './schedule/service.js';
import type { ExtensionNodeHandle } from './extension-node.js';
import {
  SCHEDULE_READY_POLL_MS,
  SCHEDULE_READY_TIMEOUT_MS,
} from './schedule/constants.js';
import type { SwarmApi } from './console/swarm-api.js';
import { SurfaceRegistry } from './surfaces/registry.js';
import { registerBuiltInSurfaces } from './surfaces/builtins.js';
import {
  SPAWNING_SURFACES,
  resolveSurfaceSpawnMode,
} from './surfaces/requirements.js';
import type { SurfaceContext } from './surfaces/types.js';
import type { SurfaceMode } from './surfaces/mode.js';
import { DEFAULT_MAX_TURN_IMAGES } from './image-cap.js';
import {
  DEFAULT_CATCH_UP_INTERVAL_MS,
  DEFAULT_SURFACE_MODE,
  isSurfaceMode,
} from './surfaces/mode.js';
import { MessageBatcher } from './batcher.js';
import { DEFAULT_GATEWAY_EXTENSION_ID } from './extension-defaults.js';
import {
  UnknownAdapterError,
  UnknownConversationError,
  InjectionNotEnabledError,
} from './errors.js';
import { LoopGuard, DEFAULT_MAX_CONSECUTIVE_BOT_TURNS } from './loop-guard.js';

/** Default batch debounce (ms) when neither the surface nor the gateway sets one. */
export const DEFAULT_DEBOUNCE_MS = 500;

/**
 * How often the engine re-sends the platform "typing" indicator during a turn.
 *
 * Matrix expires an `m.typing` notification after the timeout passed to
 * `sendTyping` (30 s in the Matrix adapter). Refreshing at half that keeps the
 * indicator continuously live without spamming the homeserver.
 */
export const TYPING_REFRESH_MS = 15_000;

/** Per-conversation typing bookkeeping, keyed `${adapterId}\0${conversationId}`. */
type TypingState = {
  /** In-flight turns for this conversation; typing persists while > 0. */
  count: number;
  /** Refresh interval; present only while typing is on. */
  timer?: NodeJS.Timeout;
};

/**
 * A conversation's instantiated surfaces plus its optional sender allowlist.
 */
type InstantiatedConversation = {
  allowedSenders?: string[];
  surfaces: DroneControlSurface[];
  tail: Promise<unknown>;
  batcher?: MessageBatcher;
  /** True when this conversation opted into external-process injection. */
  injectionEnabled: boolean;
};

/**
 * Map<adapterId, Map<conversationId, InstantiatedConversation>>
 *
 * Each conversation gets a dedicated ordered list of control surface
 * instances, created at start() time. The key "*" is the per-adapter
 * wildcard catch-all, evaluated last.
 */
type AdapterSurfaces = Map<string, InstantiatedConversation>;

function senderAllowed(
  allowed: string[] | undefined,
  senderId: string | undefined
): boolean {
  if (!allowed) return true;
  return senderId !== undefined && allowed.includes(senderId);
}

/**
 * Append `fn` to a conversation's serial dispatch chain, returning a promise
 * that settles with `fn`. Guarantees that message N+1 starts only after
 * message N settles, so a conversation never runs two agent turns at once.
 */
function runOnTail<T>(
  conv: InstantiatedConversation,
  fn: () => Promise<T>
): Promise<T> {
  const result = conv.tail.then(fn, fn);
  conv.tail = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

/**
 * Resolve a conversation's batch debounce: the surface's
 * `config.batch.debounceMs` when present, otherwise the gateway-wide
 * `batch.debounceMs`, otherwise the built-in default.
 */
function resolveDebounceMs(
  specConfig: Record<string, unknown> | undefined,
  gatewayConfig: GatewayConfig
): number {
  const batch = specConfig?.batch as { debounceMs?: number } | undefined;
  if (typeof batch?.debounceMs === 'number') return batch.debounceMs;
  const gatewayMs = gatewayConfig.batch?.debounceMs;
  if (typeof gatewayMs === 'number') return gatewayMs;
  return DEFAULT_DEBOUNCE_MS;
}

/** True when a surface opted into scheduling via `config.schedule.enabled`. */
function isScheduleEnabled(spec: ControlSurfaceSpec): boolean {
  const schedule = spec.config?.schedule as { enabled?: unknown } | undefined;
  return schedule?.enabled === true;
}

export class GatewayEngine {
  private adapters: Map<string, DroneServiceAdapter> = new Map();
  private controlSurfaces: Map<string, AdapterSurfaces> = new Map();
  private config: GatewayConfig;
  private backends: SpawnBackendRegistry;
  private swarm: SwarmApi | undefined;
  private surfaceRegistry = new SurfaceRegistry();
  private node: ExtensionNodeHandle | undefined;
  private scheduleService: ScheduleService;
  private loopGuard: LoopGuard;

  /** Live typing state per adapter+conversation (see {@link TypingState}). */
  private typing = new Map<string, TypingState>();

  constructor(
    config: GatewayConfig,
    backends: SpawnBackendRegistry,
    swarm?: SwarmApi,
    node?: ExtensionNodeHandle
  ) {
    this.config = config;
    this.backends = backends;
    this.swarm = swarm;
    this.node = node;
    registerBuiltInSurfaces(this.surfaceRegistry);
    this.loopGuard = this.createLoopGuard();
    this.scheduleService = new ScheduleService({
      getNode: () => this.node,
      getWakeupStore: adapterId => this.getWakeupStore(adapterId),
      logger,
      extensionId: this.config.swarmExtension?.id,
    });
    if (node) {
      node.setHandlers({
        onSessionStarted: snapshot =>
          this.scheduleService.registerSession(snapshot),
        onSessionEnded: event => this.scheduleService.unregisterSession(event),
        onInvokeTool: (cap, params, ctx) =>
          this.scheduleService.handleInvokeTool(cap, params, ctx),
      });
    }
  }

  private createLoopGuard(): LoopGuard {
    const cfg = this.config.loopGuard;
    const botIds = new Set<string>();
    for (const adapter of this.config.serviceAdapters) {
      const userId = adapter.config.userId;
      if (typeof userId === 'string' && userId.trim() !== '')
        botIds.add(userId);
    }
    for (const id of cfg?.extraBotIds ?? []) botIds.add(id);
    return new LoopGuard({
      enabled: cfg?.enabled ?? true,
      maxConsecutiveBotTurns:
        cfg?.maxConsecutiveBotTurns ?? DEFAULT_MAX_CONSECUTIVE_BOT_TURNS,
      botIds,
    });
  }

  async start(): Promise<void> {
    logger.info(
      `Starting gateway with ${this.config.serviceAdapters.length} adapter(s) ` +
        `(spawn backends: ${this.backends.types().join(', ') || 'none'})`
    );
    logger.info(
      {
        enabled: this.loopGuard.enabled,
        maxConsecutiveBotTurns: this.loopGuard.maxConsecutiveBotTurns,
        botIds: [...this.loopGuard.botIds],
      },
      'Loop guard configured'
    );

    const scheduleEnabled = new Map<string, Set<string>>();

    for (const adapterConfig of this.config.serviceAdapters) {
      const adapter = await this.createAdapter(adapterConfig);
      adapter.onMessage(msg => {
        void this.handleMessage(msg);
      });
      await adapter.start();
      this.adapters.set(adapterConfig.id, adapter);

      const byConv: AdapterSurfaces = new Map();
      for (const [convId, conv] of adapterConfig.conversations) {
        logger.info(
          { adapterId: adapterConfig.id, conversationId: convId },
          `Conversation "${convId}" surfaces: ${conv.surfaces
            .map(s => this.describeSurface(s))
            .join(', ')}`
        );
        for (const spec of conv.surfaces) {
          const surfaceMode = this.resolveSurfaceMode(spec);
          if (surfaceMode === 'active') continue;
          const catchUp = spec.config?.catchUp as
            { intervalMs?: number } | undefined;
          const intervalMs =
            catchUp?.intervalMs ?? DEFAULT_CATCH_UP_INTERVAL_MS;
          logger.info(
            {
              adapterId: adapterConfig.id,
              conversationId: convId,
              mode: surfaceMode,
              catchUpIntervalMs: intervalMs,
            },
            `Surface "${spec.type}" runs in ${surfaceMode} mode ` +
              `(catch-up interval ${intervalMs} ms)`
          );
        }
        const surfaces = conv.surfaces.map(spec =>
          this.createControlSurface(spec, convId, adapterConfig.id)
        );
        // Batching is enabled only for an EXACT conversation (never the
        // wildcard) whose sole surface opts in by defining handleBatch.
        const soleSurface = surfaces.length === 1 ? surfaces[0] : undefined;
        const eligible =
          convId !== '*' && soleSurface?.handleBatch !== undefined;
        const record: InstantiatedConversation = {
          allowedSenders: conv.allowedSenders,
          surfaces,
          tail: Promise.resolve(),
          injectionEnabled: conv.injectionEnabled === true,
        };
        if (eligible) {
          record.batcher = new MessageBatcher(
            resolveDebounceMs(conv.surfaces[0]?.config, this.config),
            batch => {
              void this.dispatchBatch(adapterConfig.id, convId, record, batch);
            }
          );
        }
        byConv.set(convId, record);
      }
      this.controlSurfaces.set(adapterConfig.id, byConv);

      const hasDataPath =
        typeof adapterConfig.config?.dataPath === 'string' &&
        (adapterConfig.config.dataPath as string).trim() !== '';
      const hasPersonaSurface = [...adapterConfig.conversations.values()].some(
        c => c.surfaces.some(s => s.type === 'persona-assignment')
      );
      if (hasPersonaSurface && !hasDataPath) {
        logger.warn(
          { adapterId: adapterConfig.id },
          'persona-assignment continuity and outbound ledger are disabled: this adapter has no "dataPath"'
        );
      }

      const schedulingRequested = [
        ...adapterConfig.conversations.values(),
      ].some(conv => conv.surfaces.some(isScheduleEnabled));
      if (schedulingRequested && !hasDataPath) {
        logger.warn(
          { adapterId: adapterConfig.id },
          'scheduling is disabled: this adapter has no "dataPath"'
        );
      }
      if (hasDataPath) {
        const convs = new Set<string>();
        for (const [convId, conv] of adapterConfig.conversations) {
          if (convId !== '*' && conv.surfaces.some(isScheduleEnabled)) {
            convs.add(convId);
          }
        }
        if (convs.size > 0) scheduleEnabled.set(adapterConfig.id, convs);
      }

      logger.info(
        `Adapter "${adapterConfig.id}" (${adapterConfig.type}) started ` +
          `with ${adapterConfig.conversations.size} conversation(s)`
      );
    }

    this.scheduleService.setEnabledConversations(scheduleEnabled);
    for (const [adapterId, convs] of scheduleEnabled) {
      for (const conversationId of convs) {
        logger.info(
          { adapterId, conversationId },
          'scheduling enabled for conversation'
        );
      }
    }
  }

  /**
   * Run one dispatch step and contain any failure. A rejected send, or a
   * throwing surface, must not become an unhandled rejection. Log the failure
   * and let the conversation continue.
   */
  private async runDispatch(
    adapterId: string,
    conversationId: string,
    fn: () => Promise<void>
  ): Promise<void> {
    try {
      await fn();
    } catch (err) {
      logger.error(
        { adapterId, conversationId, err },
        'Dispatch failed; contained (conversation continues)'
      );
    }
  }

  /**
   * Mark a conversation as being processed: advance the read receipt for the
   * inbound event and start (or refresh) the platform typing indicator.
   *
   * Called only on turn-bearing paths. `injectMessage` deliberately does not
   * call this — a literal post has no turn, so typing would be a lie.
   * Best-effort throughout: cosmetic failures must never fail a turn.
   */
  private async beginProcessing(
    adapterId: string,
    conversationId: string,
    platformRef?: string
  ): Promise<void> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter) return;

    void adapter.sendReadReceipt?.(conversationId, platformRef);

    if (!adapter.setTyping) return;
    const key = `${adapterId}\0${conversationId}`;
    const state = this.typing.get(key) ?? { count: 0 };
    state.count += 1;
    if (!state.timer) {
      void adapter.setTyping(conversationId, true);
      // Re-arm well inside the adapter's expiry window so the indicator never
      // blinks off mid-turn.
      state.timer = setInterval(() => {
        void adapter.setTyping?.(conversationId, true);
      }, TYPING_REFRESH_MS);
      state.timer.unref?.();
    }
    this.typing.set(key, state);
  }

  /**
   * Counterpart to {@link beginProcessing}. Decrements the in-flight count and
   * only clears the indicator once no turn remains for this conversation, so a
   * queued turn queued behind another does not blink the indicator off.
   */
  private async endProcessing(
    adapterId: string,
    conversationId: string
  ): Promise<void> {
    const key = `${adapterId}\0${conversationId}`;
    const state = this.typing.get(key);
    if (!state) return;

    state.count -= 1;
    if (state.count > 0) return;

    if (state.timer) {
      clearInterval(state.timer);
      state.timer = undefined;
    }
    this.typing.delete(key);
    await this.adapters.get(adapterId)?.setTyping?.(conversationId, false);
  }

  private async handleMessage(msg: AdapterMessage): Promise<void> {
    if (
      this.loopGuard.shouldDrop(msg.adapterId, msg.conversationId, msg.senderId)
    ) {
      return;
    }

    logger.debug(
      { adapterId: msg.adapterId, conversationId: msg.conversationId },
      'Handling message'
    );

    const byConv = this.controlSurfaces.get(msg.adapterId);
    if (!byConv) return;

    // A conversation whose allowlist excludes this sender is not a match, so
    // dispatch falls through to the wildcard.
    const exact = byConv.get(msg.conversationId);
    const wildcard = byConv.get('*');

    const exactApplies =
      exact !== undefined && senderAllowed(exact.allowedSenders, msg.senderId);

    // Batch-eligible exact conversation: buffer and flush as one turn. The
    // immediate path below is untouched for every other case (wildcard,
    // non-batch surfaces, multi-surface conversations).
    if (exactApplies && exact?.batcher) {
      exact.batcher.push(msg);
      return;
    }

    const wildcardApplies =
      wildcard !== undefined &&
      senderAllowed(wildcard.allowedSenders, msg.senderId);

    const candidates: DroneControlSurface[] = [
      ...(exactApplies && exact ? exact.surfaces : []),
      ...(wildcardApplies && wildcard ? wildcard.surfaces : []),
    ];

    // Serialize dispatch per conversation so two messages for one conversation
    // never run concurrently (which would double-spawn and corrupt the stream).
    const queue = exactApplies ? exact : wildcard;
    if (!queue) return;

    await this.runDispatch(msg.adapterId, msg.conversationId, () =>
      runOnTail(queue, async () => {
        await this.beginProcessing(
          msg.adapterId,
          msg.conversationId,
          msg.platformRef
        );
        try {
          for (const surface of candidates) {
            const result = await surface.handleMessage(msg);
            if (result.handled) {
              if (result.response) {
                const adapter = this.adapters.get(msg.adapterId);
                if (adapter) {
                  await adapter.sendMessage(
                    msg.conversationId,
                    result.response
                  );
                }
              }
              return;
            }
          }

          logger.debug(
            { adapterId: msg.adapterId, conversationId: msg.conversationId },
            'Message unhandled by any control surface'
          );
        } finally {
          await this.endProcessing(msg.adapterId, msg.conversationId);
        }
      })
    );
  }

  /**
   * Dispatch a buffered batch as one turn, serialized on the conversation's
   * tail so it queues behind any in-flight turn. The sole batch-eligible
   * surface owns tagging + merge; the engine only posts the reply.
   */
  private async dispatchBatch(
    adapterId: string,
    conversationId: string,
    conv: InstantiatedConversation,
    batch: AdapterMessage[]
  ): Promise<void> {
    await this.runDispatch(adapterId, conversationId, () =>
      runOnTail(conv, async () => {
        const surface = conv.surfaces[0];
        if (!surface?.handleBatch) return;
        // Mark the newest message in the batch read + start typing. A batch of
        // N messages has N candidate event ids and one room state, so the head
        // of the batch is the one that defines "read up to".
        await this.beginProcessing(
          adapterId,
          conversationId,
          batch[batch.length - 1]?.platformRef
        );
        try {
          const result = await surface.handleBatch(batch);
          if (result.handled) {
            if (result.response) {
              const adapter = this.adapters.get(adapterId);
              if (adapter) {
                await adapter.sendMessage(conversationId, result.response);
              }
            }
            return;
          }
          logger.debug(
            { adapterId, conversationId },
            'Batch unhandled by any control surface'
          );
        } finally {
          await this.endProcessing(adapterId, conversationId);
        }
      })
    );
  }
  async stop(): Promise<void> {
    logger.info('Stopping gateway...');
    // Clear every live typing refresh timer before adapters go away, so no
    // interval survives shutdown and tries to talk to a stopped client.
    for (const [key, state] of this.typing) {
      if (state.timer) clearInterval(state.timer);
      const [adapterId, ...rest] = key.split('\0');
      void this.adapters
        .get(adapterId)
        ?.setTyping?.(rest.join('\0'), false);
    }
    this.typing.clear();

    for (const [id, adapter] of this.adapters) {
      logger.debug(`Stopping adapter "${id}"`);
      await adapter.stop();
    }
    this.adapters.clear();

    // Drop any pending batch flush before tearing down surfaces.
    for (const byConv of this.controlSurfaces.values()) {
      for (const conv of byConv.values()) {
        conv.batcher?.dispose();
      }
    }

    // Dispose every instantiated surface so spawning surfaces terminate their
    // live agents instead of leaking them past shutdown.
    for (const byConv of this.controlSurfaces.values()) {
      for (const conv of byConv.values()) {
        for (const surface of conv.surfaces) {
          if (surface.dispose) {
            try {
              await surface.dispose();
            } catch (err) {
              logger.warn({ err }, 'Surface dispose failed');
            }
          }
        }
      }
    }
    this.controlSurfaces.clear();
  }

  /** Adapter ids currently started. Backs GET /status. */
  listAdapterIds(): string[] {
    return [...this.adapters.keys()];
  }

  /** The wake-up store for an adapter, or undefined when it has no DB. */
  getWakeupStore(adapterId: string): ScheduledWakeupStore | undefined {
    return this.adapters.get(adapterId)?.wakeupStore;
  }

  /** Conversations that opted into injection. Backs GET /conversations. */
  listInjectableConversations(): Array<{
    adapterId: string;
    conversationId: string;
  }> {
    const out: Array<{ adapterId: string; conversationId: string }> = [];
    for (const [adapterId, byConv] of this.controlSurfaces) {
      for (const [conversationId, conv] of byConv) {
        if (conv.injectionEnabled) out.push({ adapterId, conversationId });
      }
    }
    return out;
  }

  /**
   * Post text into a conversation from an external process. Outbound only:
   * the message is handed straight to the adapter and does NOT go through any
   * control surface or the per-conversation dispatch tail (it may interleave
   * with a live agent turn).
   */
  async injectMessage(
    adapterId: string,
    conversationId: string,
    text: string
  ): Promise<void> {
    const byConv = this.controlSurfaces.get(adapterId);
    if (!byConv) throw new UnknownAdapterError(adapterId);
    const conv = byConv.get(conversationId);
    if (!conv) throw new UnknownConversationError(adapterId, conversationId);
    if (!conv.injectionEnabled) {
      throw new InjectionNotEnabledError(adapterId, conversationId);
    }
    await this.postToConversation(adapterId, conversationId, text);
  }

  /**
   * Send text to a conversation and record one outbound-ledger row per chunk.
   * Shared by the injection API (which gates on opt-in first) and the schedule
   * surface (internal, no gate).
   */
  private async postToConversation(
    adapterId: string,
    conversationId: string,
    text: string
  ): Promise<void> {
    const adapter = this.adapters.get(adapterId);
    if (!adapter) throw new UnknownAdapterError(adapterId);
    const chunks = adapter.splitOutbound?.(text) ?? [text];
    for (const chunk of chunks) {
      const platformRef = await adapter.sendMessage(conversationId, chunk);
      adapter.outboundLedger?.append(conversationId, {
        platformRef,
        text: chunk,
      });
    }
  }

  private async createAdapter(
    config: ResolvedServiceAdapter
  ): Promise<DroneServiceAdapter> {
    switch (config.type) {
      case 'matrix': {
        // Dynamic import avoids hard dependency when matrix-js-sdk is not installed.
        // The adapter module is expected to export MatrixServiceAdapter as a named export.
        const { MatrixServiceAdapter } = await import('./adapters/matrix.js');
        return new MatrixServiceAdapter(config.id, config.config);
      }
      default:
        throw new Error(
          `No adapter implementation available for type "${config.type}". ` +
            `Supported types: matrix`
        );
    }
  }

  private createControlSurface(
    spec: ControlSurfaceSpec,
    conversationId: string,
    adapterId: string
  ): DroneControlSurface {
    const factory = this.surfaceRegistry.get(spec.type);
    if (!factory) {
      throw new Error(
        `No control surface implementation available for type "${spec.type}". ` +
          `Supported types: ${this.surfaceRegistry.types().join(', ')}`
      );
    }
    return factory(spec, conversationId, this.surfaceContext(spec, adapterId));
  }

  /**
   * The beacon a conversation's spawns target, taken from the surface's
   * `config.targetBeaconId`. Present means coordinator mode; absent means
   * local mode (no beacon).
   */
  private resolveTargetBeaconId(spec: ControlSurfaceSpec): string | undefined {
    const override = spec.config?.targetBeaconId;
    if (typeof override === 'string' && override.trim() !== '') return override;
    return undefined;
  }

  /**
   * The per-turn inbound image cap for an adapter's surfaces, taken from the
   * adapter's `media.maxImages` and defaulted when the config left it unset.
   */
  private resolveMaxTurnImages(adapterId: string): number {
    const adapter = this.config.serviceAdapters.find(a => a.id === adapterId);
    const media = adapter?.config?.media as
      | { maxImages?: unknown }
      | undefined;
    return typeof media?.maxImages === 'number'
      ? media.maxImages
      : DEFAULT_MAX_TURN_IMAGES;
  }

  /** One-line description of a surface's resolved spawn mode for startup logs. */
  private describeSurface(spec: ControlSurfaceSpec): string {
    if (!SPAWNING_SURFACES.has(spec.type)) return spec.type;
    const mode = resolveSurfaceSpawnMode(spec);
    const beacon = this.resolveTargetBeaconId(spec);
    const surfaceMode = this.resolveSurfaceMode(spec);
    const placement =
      mode === 'coordinator' ? `coordinator:${beacon}` : 'local';
    return `${spec.type}(${placement},${surfaceMode})`;
  }

  /** The surface's delivery-and-reply mode, defaulted to `active`. */
  private resolveSurfaceMode(spec: ControlSurfaceSpec): SurfaceMode {
    const raw = spec.config?.mode;
    return isSurfaceMode(raw) ? raw : DEFAULT_SURFACE_MODE;
  }

  /**
   * The spawn backend a surface uses, inferred from its mode. Throws when the
   * required backend is not registered (the loader guarantees it normally is).
   */
  private resolveSpawnBackend(spec: ControlSurfaceSpec): SpawnBackend {
    const mode = resolveSurfaceSpawnMode(spec);
    const backend = this.backends.get(mode);
    if (!backend) {
      throw new Error(
        `No "${mode}" spawn backend is registered, but a "${spec.type}" ` +
          `surface requires it.`
      );
    }
    return backend;
  }

  private surfaceContext(
    spec: ControlSurfaceSpec,
    adapterId: string
  ): SurfaceContext {
    const cfg = spec.config ?? {};
    const lifecycle = cfg.lifecycle as { idleTimeoutMs?: number } | undefined;
    const catchUp = cfg.catchUp as { intervalMs?: number } | undefined;
    const adapter = this.adapters.get(adapterId);
    const scheduleOn =
      isScheduleEnabled(spec) && adapter?.wakeupStore !== undefined;
    return {
      spawnBackend: this.resolveSpawnBackend(spec),
      adapterId,
      swarm: this.swarm,
      targetBeaconId: this.resolveTargetBeaconId(spec),
      workingDir: cfg.workingDir as string | undefined,
      idleTimeoutMs: lifecycle?.idleTimeoutMs ?? this.config.idleTimeoutMs,
      debounceMs: resolveDebounceMs(cfg, this.config),
      snapshotStore: adapter?.snapshotStore,
      outboundLedger: adapter?.outboundLedger,
      mode: this.resolveSurfaceMode(spec),
      catchUpIntervalMs: catchUp?.intervalMs ?? DEFAULT_CATCH_UP_INTERVAL_MS,
      extensionHintPrefix:
        this.config.swarmExtension?.id ?? DEFAULT_GATEWAY_EXTENSION_ID,
      maxTurnImages: this.resolveMaxTurnImages(adapterId),
      postMessage: (conversationId, text) =>
        this.postToConversation(adapterId, conversationId, text),
      wakeupStore: scheduleOn ? adapter?.wakeupStore : undefined,
      scheduleReadiness: scheduleOn
        ? {
            isReady: (conversationId: string) =>
              this.scheduleService.isReady(adapterId, conversationId),
            timeoutMs: SCHEDULE_READY_TIMEOUT_MS,
            pollMs: SCHEDULE_READY_POLL_MS,
          }
        : undefined,
    };
  }
}

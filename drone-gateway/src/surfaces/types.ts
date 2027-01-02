import type { ControlSurfaceSpec, DroneControlSurface } from '../types.js';
import type { SpawnBackend } from '../spawn-backend.js';
import type { SwarmApi } from '../console/swarm-api.js';
import type {
  ContextSnapshotStore,
  OutboundLedgerHandle,
  ScheduledWakeupStore,
} from '../store/gateway-state-store.js';
import type { SurfaceMode } from './mode.js';

/**
 * Everything a control surface factory is allowed to depend on. Formalizing
 * this keeps surfaces from reaching into engine internals.
 */
export interface SurfaceContext {
  spawnBackend: SpawnBackend;
  /**
   * The adapter this surface belongs to (BUG-010). Passed to the spawn
   * backend so sessions are keyed per adapter + conversation — two adapters
   * can serve the same conversation ID (e.g. a shared Matrix room) without
   * racing one backend slot.
   */
  adapterId: string;
  /** Undefined in local spawn-backend mode (no coordinator to talk to). */
  swarm: SwarmApi | undefined;
  /**
   * Resolved by the engine: the conversation's
   * `controlSurfaces[].config.targetBeaconId` if valid, otherwise the
   * gateway-wide default. Absent in local spawn-backend mode.
   */
  targetBeaconId?: string;
  /**
   * Engine-resolved per-surface working directory (validated at load).
   * Absent means "use the default": local mode inherits the gateway cwd;
   * coordinator mode lets the beacon apply its `defaultSpawnRoot`.
   */
  workingDir?: string;
  /**
   * Engine-resolved inactivity timeout in ms (`config.lifecycle.idleTimeoutMs`
   * ?? gateway-wide `idleTimeoutMs`). The timer resets on any activity and on
   * any new message, so it fires only after that long with no activity at all.
   * `0` disables. Defaults are applied by SessionLifecycle when this is absent.
   */
  idleTimeoutMs?: number;
  /**
   * Engine-resolved batch debounce in ms (`config.batch.debounceMs` ??
   * gateway-wide `batch.debounceMs`). `0` disables the debounce. Defaults are
   * applied by the engine's MessageBatcher when this is absent. Inert in a
   * multi-surface conversation (batching is single-surface only).
   */
  debounceMs?: number;
  /** Absent when the adapter has no persistent DB (see D4). */
  snapshotStore?: ContextSnapshotStore;
  /** Absent when the adapter has no persistent DB (see D4). */
  outboundLedger?: OutboundLedgerHandle;
  /**
   * Delivery-and-reply mode for spawning surfaces. `active` is the default
   * and the current behaviour. Engine-resolved; defaults applied before
   * injection.
   */
  mode: SurfaceMode;
  /**
   * Periodic catch-up cadence (ms) for `observer`/`passive`. `0` disables the
   * timer. Inert in `active`. Engine-resolved; defaults applied before
   * injection.
   */
  catchUpIntervalMs: number;
  /**
   * Prefix for the extension hint stamped onto spawned agents. The lifecycle
   * composes `${extensionHintPrefix}:${adapterId}:${conversationId}`. The
   * adapter id is included so a conversation configured on more than one
   * adapter resolves to the correct one (DRONE-GW-BUG-012). Engine-resolved
   * from `config.swarmExtension.id`, defaulting to the gateway extension id so
   * local (coordinator-less) mode still stamps a stable hint.
   */
  extensionHintPrefix: string;
  /**
   * Maximum inbound images carried on one turn (`media.maxImages`), capped by
   * the surface before it merges a batch into a single turn. Engine-resolved
   * from the adapter's config, defaulting to the built-in constant.
   */
  maxTurnImages: number;
  /** Post text into this conversation from a surface. Internal, no opt-in gate. */
  postMessage: (conversationId: string, text: string) => Promise<void>;
  /** Absent when the adapter has no persistent DB (scheduling disabled). */
  wakeupStore?: ScheduledWakeupStore;
  /** Present when the surface opted into scheduling. */
  scheduleReadiness?: {
    isReady: (conversationId: string) => boolean;
    timeoutMs: number;
    pollMs: number;
  };
}

export type SurfaceFactory = (
  spec: ControlSurfaceSpec,
  conversationId: string,
  ctx: SurfaceContext
) => DroneControlSurface;

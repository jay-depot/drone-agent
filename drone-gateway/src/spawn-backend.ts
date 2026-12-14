import type {
  DroneImageContent,
  DronePortableContextExport,
} from 'drone-core';
import type {
  SpawnSession,
  SpawnBackendType,
  SpawnSessionOptions,
} from './types.js';
/**
 * Options for a single `sendMessage` turn.
 */
export interface SendMessageOptions {
  /**
   * A non-persisted system instruction to deliver with this turn. The agent
   * queues it as a system reminder (never entered into session history).
   */
  systemReminder?: string;
  /**
   * Inbound image attachments to deliver with this turn. Local mode forwards
   * them to the agent in-band; coordinator mode drops them with a warning.
   */
  images?: DroneImageContent[];
}

/**
 * Pluggable spawn backend interface.
 *
 * Implementations manage the lifecycle of persistent agent processes
 * for the gateway. Two implementations are provided:
 *
 * - `LocalSpawnBackend`: spawns `drone-agent` processes on the host
 * - `CoordinatorSpawnBackend`: delegates to the coordinator's web port
 */
export interface SpawnBackend {
  readonly type: SpawnBackendType;

  /**
   * Spawn a new persistent agent session for a conversation.
   * If a session already exists for this conversation, it should be
   * returned (idempotent).
   *
   * Callers in coordinator mode must supply `opts.targetBeaconId`.
   * Implementations may ignore `opts` when beacon targeting is not
   * applicable (local mode).
   */
  spawnSession(
    conversationId: string,
    personaId: string,
    opts?: SpawnSessionOptions
  ): Promise<SpawnSession>;

  /**
   * Send a message to an existing agent session and return the response.
   * The implementation waits for the agent to complete its turn before
   * returning (i.e., it waits for the `turnComplete` event).
   *
   * Returns `null` when the backend cannot supply a synchronous reply (used
   * by coordinator mode until the receive path lands). The caller must post
   * nothing for `null`.
   */
  sendMessage(
    session: SpawnSession,
    message: string,
    opts?: SendMessageOptions
  ): Promise<string | null>;

  /**
   * Subscribe to activity on a session. The callback fires whenever the
   * backend observes a sign of life from the agent process (e.g. an NDJSON
   * line on stdout). Returns an unsubscribe function. Backends without an
   * activity signal (coordinator mode) return a no-op unsubscribe.
   */
  onActivity(session: SpawnSession, cb: () => void): () => void;

  /**
   * Export the session's portable context. Local mode only; the coordinator
   * backend throws (no receive path exists).
   */
  exportContext(session: SpawnSession): Promise<DronePortableContextExport>;

  /** Restore a portable context into a freshly spawned session. */
  importContext(
    session: SpawnSession,
    data: DronePortableContextExport
  ): Promise<void>;

  /**
   * Terminate an agent session and clean up resources.
   */
  terminateSession(session: SpawnSession): Promise<void>;
}

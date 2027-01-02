import { logger } from '../logger.js';
import { composeExtensionHint } from '../extension-hint.js';
import type { SpawnSession } from '../types.js';
import type { SurfaceContext } from './types.js';
import type { SendMessageOptions } from '../spawn-backend.js';

export const DEFAULT_IDLE_TIMEOUT_MS = 300_000;

/** Absolute ceiling on a single turn, regardless of activity. */
export const TURN_HARD_CAP_MS = 3_600_000;

/**
 * Options for `SessionLifecycle.send`. Extends the backend send options with a
 * restart hook the lifecycle calls before it retries a failed turn.
 */
export interface LifecycleSendOptions extends SendMessageOptions {
  onRestart?: () => void | Promise<void>;
}

export interface SessionLifecycleOptions {
  surfaceType: string;
  conversationId: string;
  personaId: string;
  ctx: SurfaceContext;
}

/**
 * Owns a surface's single agent session: spawn-on-demand, inactivity-timeout
 * termination, one-shot death recovery, and shutdown disposal. All work is
 * serialized on an internal tail so a surface instance shared by several
 * conversations (e.g. the wildcard) can never overlap two turns.
 *
 * Hang protection has two layers: an inactivity timer that resets on any sign
 * of life (D1), and an absolute per-turn hard cap that never resets (D2).
 */
export class SessionLifecycle {
  private session: SpawnSession | null = null;
  private inactivityTimer: NodeJS.Timeout | null = null;
  private hardCapTimer: NodeJS.Timeout | null = null;
  private detachActivity: (() => void) | null = null;
  private disposed = false;
  private tail: Promise<unknown> = Promise.resolve();
  private readonly inactivityMs: number;
  private readinessDone = false;

  constructor(private readonly opts: SessionLifecycleOptions) {
    this.inactivityMs = opts.ctx.idleTimeoutMs ?? DEFAULT_IDLE_TIMEOUT_MS;
  }

  run<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.tail.then(fn, fn);
    this.tail = result.then(
      () => undefined,
      () => undefined
    );
    return result;
  }

  private async ensureSession(): Promise<SpawnSession> {
    if (this.session) return this.session;
    const session = await this.opts.ctx.spawnBackend.spawnSession(
      this.opts.conversationId,
      this.opts.personaId,
      {
        adapterId: this.opts.ctx.adapterId,
        targetBeaconId: this.opts.ctx.targetBeaconId,
        workingDir: this.opts.ctx.workingDir,
        extensionHint: composeExtensionHint(
          this.opts.ctx.extensionHintPrefix,
          this.opts.ctx.adapterId,
          this.opts.conversationId
        ),
      }
    );
    this.session = session;
    this.detachActivity = this.opts.ctx.spawnBackend.onActivity(session, () =>
      this.resetInactivityTimer()
    );
    this.resetInactivityTimer();

    const store = this.opts.ctx.snapshotStore;
    if (store) {
      const snapshot = store.getSnapshot(this.opts.conversationId);
      if (snapshot) {
        try {
          await this.opts.ctx.spawnBackend.importContext(session, snapshot);
        } catch (err) {
          logger.warn(
            { err, conversationId: this.opts.conversationId },
            'Context restore failed; starting with a fresh context'
          );
        }
      }
    }
    return session;
  }

  private clearInactivityTimer(): void {
    if (this.inactivityTimer) {
      clearTimeout(this.inactivityTimer);
      this.inactivityTimer = null;
    }
  }

  /**
   * (Re)arm the inactivity timer. It fires only after `inactivityMs` of TOTAL
   * silence: every activity signal (an NDJSON line from the child, or a new
   * message) calls this again, so a turn that keeps making progress is never
   * killed. A non-positive `inactivityMs` disables the timer.
   */
  private resetInactivityTimer(): void {
    this.clearInactivityTimer();
    if (this.inactivityMs <= 0 || this.disposed) return;
    this.inactivityTimer = setTimeout(() => {
      const session = this.session;
      if (session) {
        void this.killSession(session, 'inactivity');
      }
    }, this.inactivityMs);
    this.inactivityTimer.unref();
  }

  private clearHardCap(): void {
    if (this.hardCapTimer) {
      clearTimeout(this.hardCapTimer);
      this.hardCapTimer = null;
    }
  }

  /**
   * Arm the absolute ceiling for ONE turn. It never resets, so a turn that
   * chatters forever still dies at the cap. Cleared when the turn settles.
   */
  private armHardCap(session: SpawnSession): void {
    this.clearHardCap();
    this.hardCapTimer = setTimeout(() => {
      void this.killSession(session, 'hard cap');
    }, TURN_HARD_CAP_MS);
    this.hardCapTimer.unref();
  }

  private detachActivitySignal(): void {
    if (this.detachActivity) {
      this.detachActivity();
      this.detachActivity = null;
    }
  }

  /**
   * Preemptively drop a session: clear the timers and null the live pointer
   * BEFORE awaiting the backend terminate, so a late reply from the doomed
   * turn cannot resurrect it, and the identity check in `send` cannot null a
   * newer session. Runs off the tail on purpose — a hung turn would otherwise
   * keep the tail busy and the kill would never run.
   */
  private async killSession(
    session: SpawnSession,
    reason: string
  ): Promise<void> {
    if (this.session !== session) return;
    this.session = null;
    this.readinessDone = false;
    this.clearInactivityTimer();
    this.clearHardCap();
    this.detachActivitySignal();
    logger.info(
      { conversationId: this.opts.conversationId },
      `${reason} timeout: terminating ${this.opts.surfaceType} agent`
    );
    try {
      await this.opts.ctx.spawnBackend.terminateSession(session);
    } catch (err) {
      logger.warn({ err }, `${reason}-timeout terminate failed`);
    }
  }

  /**
   * Wait (bounded) until the gateway's schedule registry knows this
   * conversation's session, so the injected schedule tools exist before the
   * first turn (D10). Runs ONCE per session; on timeout it continues and logs
   * a degradation. A no-op when the surface did not opt into scheduling.
   */
  private async awaitReadiness(): Promise<void> {
    const r = this.opts.ctx.scheduleReadiness;
    if (!r || this.readinessDone) return;
    this.readinessDone = true;
    const deadline = Date.now() + r.timeoutMs;
    while (!r.isReady(this.opts.conversationId) && Date.now() < deadline) {
      await new Promise(res => setTimeout(res, r.pollMs));
    }
    if (!r.isReady(this.opts.conversationId)) {
      logger.warn(
        { conversationId: this.opts.conversationId },
        'schedule tools not ready before first turn; continuing'
      );
    }
  }

  async send(
    text: string,
    opts?: LifecycleSendOptions
  ): Promise<string | null> {
    return this.run(async () => {
      if (this.disposed) throw new Error('surface disposed');
      const session = await this.ensureSession();
      await this.awaitReadiness();
      const sendOpts: SendMessageOptions | undefined =
        opts?.systemReminder || opts?.images?.length
          ? {
              ...(opts.systemReminder
                ? { systemReminder: opts.systemReminder }
                : {}),
              ...(opts.images?.length ? { images: opts.images } : {}),
            }
          : undefined;
      try {
        this.resetInactivityTimer();
        this.armHardCap(session);
        const response = await this.opts.ctx.spawnBackend.sendMessage(
          session,
          text,
          sendOpts
        );
        this.clearHardCap();
        this.resetInactivityTimer();
        await this.snapshot();
        return response;
      } catch (err) {
        this.clearHardCap();
        logger.warn(
          { err, conversationId: this.opts.conversationId },
          'sendMessage failed; re-spawning agent and retrying once'
        );
        await opts?.onRestart?.();
        try {
          await this.opts.ctx.spawnBackend.terminateSession(session);
        } catch {
          // best effort
        }
        if (this.session === session) {
          this.session = null;
          this.detachActivitySignal();
        }
        const fresh = await this.ensureSession();
        this.resetInactivityTimer();
        this.armHardCap(fresh);
        const response = await this.opts.ctx.spawnBackend.sendMessage(
          fresh,
          text,
          sendOpts
        );
        this.clearHardCap();
        this.resetInactivityTimer();
        await this.snapshot();
        return response;
      }
    });
  }

  /**
   * Export the live context and persist it for this conversation. Runs inside
   * the lifecycle tail, so exactly one backend request is ever in flight (D15).
   * A snapshot failure is non-fatal: the turn already succeeded.
   */
  private async snapshot(): Promise<void> {
    const store = this.opts.ctx.snapshotStore;
    const session = this.session;
    if (!store || !session) return;
    try {
      const context = await this.opts.ctx.spawnBackend.exportContext(session);
      const bytes = Buffer.byteLength(JSON.stringify(context), 'utf8');
      store.saveSnapshot(this.opts.conversationId, context);
      logger.debug(
        { conversationId: this.opts.conversationId, bytes },
        'Saved context snapshot'
      );
    } catch (err) {
      logger.warn(
        { err, conversationId: this.opts.conversationId },
        'Context snapshot failed'
      );
    }
  }

  async dispose(): Promise<void> {
    this.disposed = true;
    this.clearInactivityTimer();
    this.clearHardCap();
    this.detachActivitySignal();
    const session = this.session;
    this.session = null;
    if (!session) return;
    try {
      await this.opts.ctx.spawnBackend.terminateSession(session);
    } catch (err) {
      logger.warn({ err }, 'Dispose terminate failed');
    }
  }
}

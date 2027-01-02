import { randomUUID } from 'node:crypto';
import type { DroneSessionSnapshot, DroneSessionEndedEvent } from 'drone-core';
import type { InvokeResult } from 'drone-swarm-common';
import type { ScheduledWakeupStore } from '../store/gateway-state-store.js';
import { DEFAULT_GATEWAY_EXTENSION_ID } from '../extension-defaults.js';
import { parseExtensionHint } from '../extension-hint.js';
import { SCHEDULE_CAPABILITIES, scheduleGuidanceFragment } from './catalog.js';
import {
  INJECT_RETRY_DELAYS_MS,
  SCHEDULE_GUIDANCE_INJECTION_ID,
} from './constants.js';
import { formatHuman, resolveDueAt, type InvokeCtxLike } from './invoke.js';

/** The node surface the service needs. A no-op delegate is acceptable. */
export interface ScheduleNodeHandle {
  injectFragment(input: { target: string; id: string; content: string }): void;
  /**
   * Select the schedule capabilities as tools for a session.
   *
   * Resolves once the target agent confirms its registry holds them. The
   * service gates session registration on that confirmation, so "ready" means
   * the tools are live rather than merely sent.
   */
  injectTools(input: {
    target: string;
    capabilities: string[];
  }): Promise<{ applied: boolean }>;
}

export interface ScheduleServiceDeps {
  getNode: () => ScheduleNodeHandle | undefined;
  getWakeupStore: (adapterId: string) => ScheduledWakeupStore | undefined;
  logger: {
    info: (o: unknown, m?: string) => void;
    warn: (m: string, o?: unknown) => void;
    error: (m: string, o?: unknown) => void;
  };
  /** The gateway's extension id, used to strip the session hint prefix. */
  extensionId?: string;
}

interface SessionRef {
  adapterId: string;
  conversationId: string;
}

/** The scheduling readiness of one (adapter, conversation) pair. */
export type ScheduleReadiness = 'ready' | 'pending' | 'absent';

/**
 * Tracks which agent sessions belong to which conversation, injects the
 * schedule tools + guidance fragment when a session starts, and answers the
 * three schedule invoke calls. The session map is the bridge between an
 * invoke's `sessionId` and the conversation to read/write.
 */
export class ScheduleService {
  private sessions = new Map<string, SessionRef>();
  private enabled = new Map<string, Set<string>>();
  private pending = new Map<string, SessionRef>();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(private readonly deps: ScheduleServiceDeps) {}

  /** Replace the schedule-enabled conversations, keyed by adapter id. */
  setEnabledConversations(entries: Map<string, Set<string>>): void {
    this.enabled = entries;
  }

  private isEnabled(adapterId: string, conversationId: string): boolean {
    return this.enabled.get(adapterId)?.has(conversationId) ?? false;
  }

  registerSession(snapshot: DroneSessionSnapshot): void {
    const hint = snapshot.extensionHint;
    if (!hint) return;
    const extId = this.deps.extensionId ?? DEFAULT_GATEWAY_EXTENSION_ID;
    const parsed = parseExtensionHint(extId, hint);
    if (!parsed.ok) {
      if (parsed.reason === 'malformed') {
        this.deps.logger.warn(`scheduling: malformed extension hint "${hint}"`);
      }
      return;
    }
    const { adapterId, conversationId } = parsed;
    if (!this.isEnabled(adapterId, conversationId)) return;
    const node = this.deps.getNode();
    if (!node) return;
    this.pending.set(snapshot.sessionId, { adapterId, conversationId });
    node.injectFragment({
      target: snapshot.sessionId,
      id: SCHEDULE_GUIDANCE_INJECTION_ID,
      content: scheduleGuidanceFragment(),
    });
    this.attemptToolsInjection(snapshot.sessionId, 1);
  }

  /**
   * Attempt to select the schedule tools for one session.
   *
   * The session registers ONLY when the agent confirms its registry holds the
   * tools, because `isReady()` is what the first turn's readiness wait polls:
   * "the frame was sent" is not "the tools are there". A cold agent can miss
   * the ack window at spawn, so an unconfirmed attempt is re-attempted on the
   * bounded backoff in `INJECT_RETRY_DELAYS_MS` rather than dropped. Attempt 1
   * is this call; each later attempt waits one more delay.
   */
  private attemptToolsInjection(sessionId: string, attempt: number): void {
    const ref = this.pending.get(sessionId);
    if (!ref) return;
    const node = this.deps.getNode();
    if (!node) {
      this.pending.delete(sessionId);
      return;
    }
    node
      .injectTools({
        target: sessionId,
        capabilities: SCHEDULE_CAPABILITIES.map(c => c.name),
      })
      .then(({ applied }) => {
        if (applied) {
          this.pending.delete(sessionId);
          this.cancelRetry(sessionId);
          this.sessions.set(sessionId, ref);
          return;
        }
        this.scheduleRetry(sessionId, ref, attempt);
      })
      .catch(() => {
        // Never reject into the session-started handler: a failed attempt is
        // retried, and exhaustion is surfaced by `scheduleRetry`.
        this.scheduleRetry(sessionId, ref, attempt);
      });
  }

  /**
   * Arm the next injection attempt, or surface the failure when the retry
   * budget is used up. The budget is the length of `INJECT_RETRY_DELAYS_MS`,
   * so `attempt` past its end means every attempt failed.
   */
  private scheduleRetry(
    sessionId: string,
    ref: SessionRef,
    attempt: number
  ): void {
    this.cancelRetry(sessionId);
    const delay = INJECT_RETRY_DELAYS_MS[attempt - 1];
    if (delay === undefined) {
      this.pending.delete(sessionId);
      const detail = {
        sessionId,
        adapterId: ref.adapterId,
        conversationId: ref.conversationId,
        attempts: attempt,
      };
      this.deps.logger.warn(
        'scheduling: tools injection unconfirmed after retries; session not registered',
        detail
      );
      this.deps.logger.error('scheduling: tools injection failed', detail);
      return;
    }
    const timer = setTimeout(() => {
      this.retryTimers.delete(sessionId);
      this.attemptToolsInjection(sessionId, attempt + 1);
    }, delay);
    timer.unref();
    this.retryTimers.set(sessionId, timer);
  }

  private cancelRetry(sessionId: string): void {
    const timer = this.retryTimers.get(sessionId);
    if (timer !== undefined) {
      clearTimeout(timer);
      this.retryTimers.delete(sessionId);
    }
  }

  unregisterSession(event: DroneSessionEndedEvent): void {
    this.cancelRetry(event.sessionId);
    this.sessions.delete(event.sessionId);
    this.pending.delete(event.sessionId);
  }

  /**
   * The readiness of a (adapter, conversation) pair: `ready` once its tools
   * are confirmed, `pending` while a retry is in flight, else `absent`.
   */
  readiness(adapterId: string, conversationId: string): ScheduleReadiness {
    for (const ref of this.sessions.values()) {
      if (
        ref.adapterId === adapterId &&
        ref.conversationId === conversationId
      ) {
        return 'ready';
      }
    }
    for (const ref of this.pending.values()) {
      if (
        ref.adapterId === adapterId &&
        ref.conversationId === conversationId
      ) {
        return 'pending';
      }
    }
    return 'absent';
  }

  /**
   * True once the (adapter, conversation) is registered or waiting for its
   * tools. It is NOT false while a retry is in flight -- a pending session is
   * not an absent one.
   */
  isReady(adapterId: string, conversationId: string): boolean {
    return this.readiness(adapterId, conversationId) !== 'absent';
  }

  async handleInvokeTool(
    cap: string,
    params: unknown,
    ctx: InvokeCtxLike
  ): Promise<InvokeResult> {
    const ref = this.sessions.get(ctx.sessionId ?? '');
    if (!ref) {
      return { ok: false, status: 400, body: { error: 'unknown session' } };
    }
    const bag =
      params && typeof params === 'object'
        ? (params as Record<string, unknown>)
        : {};

    switch (cap) {
      case 'schedule_wakeup':
        return this.scheduleWakeup(ref, bag);
      case 'schedule_list': {
        const store = this.deps.getWakeupStore(ref.adapterId);
        if (!store) return this.noStore();
        return { ok: true, status: 200, body: store.list(ref.conversationId) };
      }
      case 'schedule_cancel': {
        const store = this.deps.getWakeupStore(ref.adapterId);
        if (!store) return this.noStore();
        const id = bag.id;
        if (typeof id !== 'string' || id.trim() === '') {
          return {
            ok: false,
            status: 400,
            body: { error: 'id is required' },
          };
        }
        const existed = store.get(id) !== null;
        store.remove(id);
        return { ok: true, status: 200, body: { cancelled: existed } };
      }
      default:
        return { ok: false, status: 404, body: { error: 'unknown tool' } };
    }
  }

  private scheduleWakeup(
    ref: SessionRef,
    bag: Record<string, unknown>
  ): InvokeResult {
    const store = this.deps.getWakeupStore(ref.adapterId);
    if (!store) return this.noStore();
    const note = bag.note;
    if (typeof note !== 'string' || note.trim() === '') {
      return { ok: false, status: 400, body: { error: 'note is required' } };
    }
    const resolved = resolveDueAt({ dueAt: bag.dueAt, delayMs: bag.delayMs });
    if (!resolved.ok) {
      return { ok: false, status: 400, body: { error: resolved.error } };
    }
    const id = randomUUID();
    store.insert({
      id,
      conversationId: ref.conversationId,
      note,
      dueAt: resolved.dueAt,
    });
    return {
      ok: true,
      status: 200,
      body: {
        id,
        dueAt: resolved.dueAt,
        inHuman: formatHuman(resolved.dueAt, Date.now()),
      },
    };
  }

  private noStore(): InvokeResult {
    return {
      ok: false,
      status: 503,
      body: { error: 'scheduling disabled (no dataPath)' },
    };
  }
}

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ScheduleService,
  type ScheduleNodeHandle,
} from '../src/schedule/service.js';
import { INJECT_RETRY_DELAYS_MS } from '../src/schedule/constants.js';
import type { DroneSessionSnapshot } from 'drone-core';
import type { ScheduledWakeupStore } from '../src/store/gateway-state-store.js';

const logger = {
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
};

function makeStore(): ScheduledWakeupStore & {
  rows: Map<
    string,
    {
      id: string;
      conversationId: string;
      note: string;
      dueAt: number;
      createdAt: number;
      attempts: number;
    }
  >;
} {
  const rows = new Map<
    string,
    {
      id: string;
      conversationId: string;
      note: string;
      dueAt: number;
      createdAt: number;
      attempts: number;
    }
  >();
  const claimed = new Set<string>();
  return {
    rows,
    insert(input) {
      rows.set(input.id, {
        ...input,
        createdAt: Date.now(),
        attempts: 0,
      });
    },
    list(conversationId) {
      return [...rows.values()].filter(
        r => r.conversationId === conversationId
      );
    },
    get(id) {
      return rows.get(id) ?? null;
    },
    due(conversationId, now) {
      return [...rows.values()].filter(
        r => r.conversationId === conversationId && r.dueAt <= now
      );
    },
    claim(id) {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
    release(id) {
      claimed.delete(id);
    },
    remove(id) {
      rows.delete(id);
    },
    bumpAttempts(id) {
      const row = rows.get(id);
      if (!row) return 0;
      row.attempts += 1;
      return row.attempts;
    },
  };
}

function makeSnapshot(
  overrides: Partial<DroneSessionSnapshot> = {}
): DroneSessionSnapshot {
  return {
    protocolVersion: 1,
    sessionId: 's1',
    personaId: 'coder',
    beaconId: 'b1',
    interactive: false,
    isSubagent: false,
    cwd: '/tmp',
    enabledPlugins: [],
    mountedTools: [],
    extensionHint: 'drone-gateway:matrix-1:conv-1',
    ...overrides,
  };
}

/** A node handle whose tools injection confirms by default. */
function makeNode(applied = true) {
  return {
    injectTools: vi.fn().mockResolvedValue({ applied }),
    injectFragment: vi.fn(),
  } satisfies ScheduleNodeHandle;
}

/**
 * A node handle whose tools injection follows a script of `applied` values,
 * one per attempt, defaulting to `false` once the script is used up.
 */
function makeSequenceNode(appliedSequence: boolean[]) {
  let attempt = 0;
  return {
    injectTools: vi.fn(() =>
      Promise.resolve({ applied: appliedSequence[attempt++] ?? false })
    ),
    injectFragment: vi.fn(),
  } satisfies ScheduleNodeHandle;
}

function makeService(opts: {
  store?: ScheduledWakeupStore;
  node?: ScheduleNodeHandle | undefined;
  enabled?: Map<string, Set<string>>;
}) {
  const store = opts.store;
  const service = new ScheduleService({
    getNode: () => opts.node,
    getWakeupStore: () => store,
    logger,
    extensionId: 'drone-gateway',
  });
  service.setEnabledConversations(
    opts.enabled ?? new Map([['matrix-1', new Set(['conv-1'])]])
  );
  return service;
}

describe('ScheduleService', () => {
  it('injects tools and the guidance fragment for an enabled conversation', () => {
    const node = makeNode();
    const service = makeService({ store: makeStore(), node });
    service.registerSession(makeSnapshot());
    expect(node.injectTools).toHaveBeenCalledWith({
      target: 's1',
      capabilities: ['schedule_wakeup', 'schedule_list', 'schedule_cancel'],
    });
    expect(node.injectFragment).toHaveBeenCalledWith({
      target: 's1',
      id: 'schedule-guidance',
      content: expect.stringContaining('# Scheduled Wake-ups'),
    });
  });

  it('ignores a session whose hint does not match the extension id', () => {
    const node = makeNode();
    const service = makeService({ store: makeStore(), node });
    service.registerSession(
      makeSnapshot({ extensionHint: 'other-ext:matrix-1:conv-1' })
    );
    expect(node.injectTools).not.toHaveBeenCalled();
    expect(service.isReady('matrix-1', 'conv-1')).toBe(false);
  });

  it('ignores a session for a disabled conversation', () => {
    const node = makeNode();
    const service = makeService({ store: makeStore(), node });
    service.registerSession(
      makeSnapshot({ extensionHint: 'drone-gateway:matrix-1:conv-2' })
    );
    expect(node.injectTools).not.toHaveBeenCalled();
    expect(service.isReady('matrix-1', 'conv-2')).toBe(false);
  });

  it('ignores a session with no extension hint', () => {
    const node = makeNode();
    const service = makeService({ store: makeStore(), node });
    service.registerSession(makeSnapshot({ extensionHint: undefined }));
    expect(node.injectTools).not.toHaveBeenCalled();
  });

  it('warns and does not register on a malformed hint', () => {
    logger.warn.mockClear();
    const node = makeNode();
    const service = makeService({ store: makeStore(), node });
    service.registerSession(
      makeSnapshot({ extensionHint: 'drone-gateway:conv-1' })
    );
    expect(node.injectTools).not.toHaveBeenCalled();
    expect(service.isReady('matrix-1', 'conv-1')).toBe(false);
    expect(logger.warn).toHaveBeenCalledWith(
      expect.stringContaining('malformed extension hint')
    );
  });

  it('isReady is true once the (adapter, conversation) has a registered session', async () => {
    const node = makeNode();
    const service = makeService({ store: makeStore(), node });
    expect(service.isReady('matrix-1', 'conv-1')).toBe(false);
    service.registerSession(makeSnapshot());
    // Registration completes only once the injection is confirmed.
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    service.unregisterSession({ sessionId: 's1' });
    expect(service.isReady('matrix-1', 'conv-1')).toBe(false);
  });

  it('isReady is adapter-scoped and does not report another adapter ready', async () => {
    const node = makeNode();
    const service = makeService({
      store: makeStore(),
      node,
      enabled: new Map([
        ['matrix-1', new Set(['conv-1'])],
        ['matrix-2', new Set(['conv-1'])],
      ]),
    });
    service.registerSession(makeSnapshot());
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    expect(service.isReady('matrix-2', 'conv-1')).toBe(false);
  });

  it('registers the adapter named in the hint when two adapters share the conversation', async () => {
    const node = makeNode();
    const service = makeService({
      store: makeStore(),
      node,
      enabled: new Map([
        ['matrix-druid', new Set(['conv-1'])],
        ['matrix-bard', new Set(['conv-1'])],
      ]),
    });
    service.registerSession(
      makeSnapshot({ extensionHint: 'drone-gateway:matrix-bard:conv-1' })
    );
    expect(node.injectTools).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(service.isReady('matrix-bard', 'conv-1')).toBe(true)
    );
    expect(service.isReady('matrix-druid', 'conv-1')).toBe(false);
  });

  it('does not inject into an adapter that did not enable the conversation', () => {
    const node = makeNode();
    const service = makeService({
      store: makeStore(),
      node,
      enabled: new Map([['matrix-druid', new Set(['conv-1'])]]),
    });
    service.registerSession(
      makeSnapshot({ extensionHint: 'drone-gateway:matrix-bard:conv-1' })
    );
    expect(node.injectTools).not.toHaveBeenCalled();
  });

  it('inserts a wake-up and returns the resolved instant', async () => {
    const store = makeStore();
    const service = makeService({
      store,
      node: makeNode(),
    });
    service.registerSession(makeSnapshot());
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    const dueAt = '2030-01-02T03:04:05.000Z';
    const result = await service.handleInvokeTool(
      'schedule_wakeup',
      { note: 'soup', dueAt },
      { caller: 'agent', sessionId: 's1' }
    );
    expect(result.ok).toBe(true);
    expect(result.body).toMatchObject({
      dueAt: Date.parse(dueAt),
    });
    expect(store.rows.size).toBe(1);
  });

  it('returns a 400 for a bad time', async () => {
    const service = makeService({
      store: makeStore(),
      node: makeNode(),
    });
    service.registerSession(makeSnapshot());
    // Registration lands only once the tools injection is confirmed.
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    const result = await service.handleInvokeTool(
      'schedule_wakeup',
      { note: 'soup', dueAt: 'nope' },
      { caller: 'agent', sessionId: 's1' }
    );
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it('returns a 400 when the note is missing', async () => {
    const service = makeService({
      store: makeStore(),
      node: makeNode(),
    });
    service.registerSession(makeSnapshot());
    // Registration lands only once the tools injection is confirmed.
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    const result = await service.handleInvokeTool(
      'schedule_wakeup',
      { delayMs: 1000 },
      { caller: 'agent', sessionId: 's1' }
    );
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it('lists and cancels wake-ups', async () => {
    const store = makeStore();
    store.insert({ id: 'w1', conversationId: 'conv-1', note: 'a', dueAt: 1 });
    const service = makeService({
      store,
      node: makeNode(),
    });
    service.registerSession(makeSnapshot());
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );

    const listed = await service.handleInvokeTool(
      'schedule_list',
      {},
      { caller: 'agent', sessionId: 's1' }
    );
    expect(listed.ok).toBe(true);
    expect(listed.body).toHaveLength(1);

    const cancelled = await service.handleInvokeTool(
      'schedule_cancel',
      { id: 'w1' },
      { caller: 'agent', sessionId: 's1' }
    );
    expect(cancelled).toMatchObject({ ok: true, body: { cancelled: true } });
    expect(store.rows.size).toBe(0);
  });

  it('cancelling a missing id reports cancelled:false', async () => {
    const service = makeService({
      store: makeStore(),
      node: makeNode(),
    });
    service.registerSession(makeSnapshot());
    // Registration lands only once the tools injection is confirmed.
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    const result = await service.handleInvokeTool(
      'schedule_cancel',
      { id: 'nope' },
      { caller: 'agent', sessionId: 's1' }
    );
    expect(result).toMatchObject({ ok: true, body: { cancelled: false } });
  });

  it('returns a 400 for an unknown session', async () => {
    const service = makeService({
      store: makeStore(),
      node: makeNode(),
    });
    const result = await service.handleInvokeTool(
      'schedule_wakeup',
      { note: 'x', delayMs: 1 },
      { caller: 'agent', sessionId: 'unknown' }
    );
    expect(result).toMatchObject({ ok: false, status: 400 });
  });

  it('returns a 503 for schedule_wakeup when there is no store', async () => {
    const service = makeService({
      store: undefined,
      node: makeNode(),
    });
    service.registerSession(makeSnapshot());
    // Registration lands only once the tools injection is confirmed.
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    const result = await service.handleInvokeTool(
      'schedule_wakeup',
      { note: 'x', delayMs: 1 },
      { caller: 'agent', sessionId: 's1' }
    );
    expect(result).toMatchObject({ ok: false, status: 503 });
  });

  it('returns a 404 for an unknown capability', async () => {
    const service = makeService({
      store: makeStore(),
      node: makeNode(),
    });
    service.registerSession(makeSnapshot());
    // Registration lands only once the tools injection is confirmed.
    await vi.waitFor(() =>
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true)
    );
    const result = await service.handleInvokeTool(
      'nope',
      {},
      { caller: 'agent', sessionId: 's1' }
    );
    expect(result).toMatchObject({ ok: false, status: 404 });
  });

  it('does not register when the node is absent', () => {
    const service = makeService({ store: makeStore(), node: undefined });
    service.registerSession(makeSnapshot());
    expect(service.isReady('matrix-1', 'conv-1')).toBe(false);
  });

  describe('tools-injection retry', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      logger.warn.mockClear();
      logger.error.mockClear();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('becomes ready after two unconfirmed attempts and reports PENDING meanwhile', async () => {
      const node = makeSequenceNode([false, false, true]);
      const service = makeService({ store: makeStore(), node });
      service.registerSession(makeSnapshot());

      expect(service.readiness('matrix-1', 'conv-1')).toBe('pending');
      expect(service.isReady('matrix-1', 'conv-1')).toBe(true);

      await vi.advanceTimersByTimeAsync(INJECT_RETRY_DELAYS_MS[0]);
      expect(node.injectTools).toHaveBeenCalledTimes(2);
      expect(service.readiness('matrix-1', 'conv-1')).toBe('pending');

      await vi.advanceTimersByTimeAsync(INJECT_RETRY_DELAYS_MS[1]);
      expect(node.injectTools).toHaveBeenCalledTimes(3);
      expect(service.readiness('matrix-1', 'conv-1')).toBe('ready');

      const result = await service.handleInvokeTool(
        'schedule_list',
        {},
        { caller: 'agent', sessionId: 's1' }
      );
      expect(result.ok).toBe(true);
      expect(logger.error).not.toHaveBeenCalled();
    });

    it('surfaces an operator-visible failure after the retry budget is used', async () => {
      const node = makeSequenceNode([]);
      const service = makeService({ store: makeStore(), node });
      service.registerSession(makeSnapshot());

      await vi.advanceTimersByTimeAsync(
        INJECT_RETRY_DELAYS_MS.reduce((sum, d) => sum + d, 0)
      );

      const totalAttempts = INJECT_RETRY_DELAYS_MS.length + 1;
      expect(node.injectTools).toHaveBeenCalledTimes(totalAttempts);
      expect(logger.error).toHaveBeenCalledWith(
        'scheduling: tools injection failed',
        expect.objectContaining({ attempts: totalAttempts, sessionId: 's1' })
      );
      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('tools injection unconfirmed after retries'),
        expect.objectContaining({ attempts: totalAttempts })
      );
      expect(service.readiness('matrix-1', 'conv-1')).toBe('absent');
    });

    it('stops retrying when the session ends', async () => {
      const node = makeSequenceNode([]);
      const service = makeService({ store: makeStore(), node });
      service.registerSession(makeSnapshot());

      await vi.advanceTimersByTimeAsync(INJECT_RETRY_DELAYS_MS[0]);
      expect(node.injectTools).toHaveBeenCalledTimes(2);

      service.unregisterSession({ sessionId: 's1' });
      await vi.advanceTimersByTimeAsync(10_000);

      expect(node.injectTools).toHaveBeenCalledTimes(2);
      expect(logger.error).not.toHaveBeenCalled();
      expect(service.readiness('matrix-1', 'conv-1')).toBe('absent');
    });
  });
});

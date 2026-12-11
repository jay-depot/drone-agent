import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { DronePluginRegistration } from 'drone-core';
import { createSwarmContext } from '../../src/plugins/swarm/context.js';
import { connectWebSocket } from '../../src/plugins/swarm/websocket.js';
import { silentLogger } from '../helpers.js';

/**
 * Minimal fake of the `ws` library surface the swarm plugin uses. Hoisted so
 * the `vi.mock('ws')` factory (which runs when websocket.js first imports
 * 'ws') can close over it.
 */
const { FakeWebSocket } = vi.hoisted(() => {
  class FakeWebSocket {
    static instances: FakeWebSocket[] = [];
    static OPEN = 1;
    static CLOSED = 3;
    readyState = FakeWebSocket.OPEN;
    sent: string[] = [];
    onopen: (() => void) | null = null;
    onmessage: ((event: { data: string }) => void) | null = null;
    onclose: ((event: { code: number; reason: string }) => void) | null = null;
    onerror: ((event: unknown) => void) | null = null;

    constructor(
      public url: string,
      _options?: unknown
    ) {
      FakeWebSocket.instances.push(this);
    }

    on(_event: 'upgrade', _listener: (res: unknown) => void): this {
      return this;
    }

    send(data: string): void {
      this.sent.push(data);
    }

    close(): void {
      this.readyState = FakeWebSocket.CLOSED;
    }

    emitMessage(payload: unknown): void {
      this.onmessage?.({ data: JSON.stringify(payload) });
    }

    emitOpen(): void {
      this.onopen?.();
    }
  }
  return { FakeWebSocket };
});

vi.mock('ws', () => ({ default: FakeWebSocket }));

function makeRegistration(): DronePluginRegistration {
  return {
    logger: silentLogger(),
    request: () => undefined,
  } as unknown as DronePluginRegistration;
}

describe('connectWebSocket swarm-info caching', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/info')) {
          return {
            ok: true,
            json: async () => ({
              id: 'b1',
              name: 'from-fetch',
              coordinatorHost: null,
              coordinatorPort: null,
              coordinatorLink: { configured: false, connected: false },
            }),
          } as Response;
        }
        return { ok: true, json: async () => [] } as Response;
      })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('caches the beacon info pushed in the connected handshake', () => {
    const ctx = createSwarmContext(
      'http://beacon.test',
      'agent-1',
      makeRegistration(),
      'ws://beacon.test/ws',
      'localhost:3457'
    );
    connectWebSocket(ctx);
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) throw new Error('no WebSocket constructed');

    ws.emitMessage({
      type: 'connected',
      payload: {
        agentId: 'agent-1',
        info: {
          id: 'b1',
          name: 'home-office',
          coordinatorHost: 'coord.example',
          coordinatorPort: 3456,
          coordinatorLink: { configured: true, connected: false },
        },
      },
    });

    expect(ctx.swarmInfo.getInfo()).toMatchObject({
      id: 'b1',
      name: 'home-office',
      coordinatorHost: 'coord.example',
      coordinatorPort: 3456,
    });
  });

  it('ignores a connected handshake without an info payload', () => {
    const ctx = createSwarmContext(
      'http://beacon.test',
      'agent-1',
      makeRegistration(),
      'ws://beacon.test/ws',
      'localhost:3457'
    );
    connectWebSocket(ctx);
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) throw new Error('no WebSocket constructed');

    ws.emitMessage({ type: 'connected', payload: { agentId: 'agent-1' } });
    expect(ctx.swarmInfo.getInfo()).toBeNull();
  });

  it('reloads providers from the beacon on open', async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/info')) {
        return {
          ok: true,
          json: async () => ({
            id: 'b1',
            name: 'from-fetch',
            coordinatorHost: null,
            coordinatorPort: null,
          }),
        } as Response;
      }
      return { ok: true, json: async () => [] } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const ctx = createSwarmContext(
      'http://beacon.test',
      'agent-1',
      makeRegistration(),
      'ws://beacon.test/ws',
      'localhost:3457'
    );
    connectWebSocket(ctx);
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) throw new Error('no WebSocket constructed');

    ws.emitOpen();

    expect(fetchMock).toHaveBeenCalledWith('http://beacon.test/personas');
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith('http://beacon.test/skills');
    });
  });

  it('invokes _runtime.requestShutdown on a shutdown message', () => {
    const requestShutdown = vi.fn();
    const registration = {
      logger: silentLogger(),
      request: (id: string) =>
        id === 'runtime' ? { requestShutdown } : undefined,
    } as unknown as DronePluginRegistration;
    const ctx = createSwarmContext(
      'http://beacon.test',
      'agent-1',
      registration,
      'ws://beacon.test/ws',
      'localhost:3457'
    );
    connectWebSocket(ctx);
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) throw new Error('no WebSocket constructed');

    ws.emitMessage({ type: 'shutdown' });

    expect(requestShutdown).toHaveBeenCalledTimes(1);
  });

  it('warns but does not throw when no shutdown handler is registered', () => {
    const ctx = createSwarmContext(
      'http://beacon.test',
      'agent-1',
      makeRegistration(),
      'ws://beacon.test/ws',
      'localhost:3457'
    );
    connectWebSocket(ctx);
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) throw new Error('no WebSocket constructed');

    expect(() => ws.emitMessage({ type: 'shutdown' })).not.toThrow();
  });

  it('reconnects forever after close (no attempt cap)', () => {
    vi.useFakeTimers();
    try {
      const ctx = createSwarmContext(
        'http://beacon.test',
        'agent-1',
        makeRegistration(),
        'ws://beacon.test/ws',
        'localhost:3457'
      );
      connectWebSocket(ctx);

      // Drive six consecutive closes without a successful open. The old
      // capped budget (5) would stop after the fifth; eternal retry must not.
      for (let i = 0; i < 6; i++) {
        const ws = FakeWebSocket.instances.at(-1);
        if (!ws) throw new Error('no WebSocket constructed');
        ws.onclose?.({ code: 1006, reason: 'lost' });
        vi.advanceTimersByTime(15 * 60 * 1000 + 1);
      }

      expect(FakeWebSocket.instances.length).toBeGreaterThanOrEqual(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not reconnect after an intentional shutdown close', () => {
    vi.useFakeTimers();
    try {
      const ctx = createSwarmContext(
        'http://beacon.test',
        'agent-1',
        makeRegistration(),
        'ws://beacon.test/ws',
        'localhost:3457'
      );
      connectWebSocket(ctx);
      const count = FakeWebSocket.instances.length;

      ctx.shuttingDown = true;
      FakeWebSocket.instances.at(-1)?.onclose?.({
        code: 1000,
        reason: 'shutdown',
      });
      vi.advanceTimersByTime(15 * 60 * 1000 + 1);

      expect(FakeWebSocket.instances.length).toBe(count);
    } finally {
      vi.useRealTimers();
    }
  });
});

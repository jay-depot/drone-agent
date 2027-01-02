import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';

// The spawn/message handlers run against the real database layer, so stub
// the handler modules and observe dispatch + response shaping instead.
vi.mock('../src/routes/spawn-handlers.js', () => ({
  handleSpawnAgent: vi.fn(),
  handleListSpawns: vi.fn(),
  handleGetSpawn: vi.fn(),
  handleTerminateSpawn: vi.fn(),
}));

vi.mock('../src/routes/message-handlers.js', () => ({
  handleDeliverMessage: vi.fn(),
}));

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

vi.mock('../src/routes/context.js', async () => {
  return {
    triggerCoordinatorSync: vi.fn().mockResolvedValue({ success: true }),
  };
});

/**
 * Stand-in for the trust module. `state.pin` is what the live getter returns;
 * `reload` models the disk re-read a reconnect performs. A test can flip
 * `state.pin` to model the one-shot redeem rewriting the trust file.
 */
const trust = vi.hoisted(() => {
  const state = { pin: 'initial-pem' as string | undefined };
  return {
    state,
    reload: vi.fn(async () => undefined),
  };
});

vi.mock('../src/coordinator-trust.js', async importOriginal => {
  const actual =
    await importOriginal<typeof import('../src/coordinator-trust.js')>();
  return {
    ...actual,
    getCoordinatorCertPem: () => trust.state.pin,
    reloadCoordinatorTrust: trust.reload,
  };
});

/**
 * Capture the WebSocket instances the client constructs so tests can drive
 * the message loop. Declared before the dynamic imports below because the
 * `ws` mock factory closes over it and runs when coordinator-ws.js first
 * imports 'ws'.
 */
class FakeWebSocket extends EventEmitter {
  static instances: FakeWebSocket[] = [];
  static OPEN = 1;
  static lastOptions: Record<string, unknown> | undefined;
  sent: string[] = [];
  readyState = FakeWebSocket.OPEN;
  options: Record<string, unknown> | undefined;

  constructor(_url?: string, options?: Record<string, unknown>) {
    super();
    this.options = options;
    FakeWebSocket.lastOptions = options;
    FakeWebSocket.instances.push(this);
  }

  send(data: string, cb?: (err?: Error) => void): void {
    this.sent.push(data);
    cb?.();
  }

  close(): void {
    this.readyState = 3;
    this.emit('close');
  }
}

vi.mock('ws', () => ({ default: FakeWebSocket }));

const { handleSpawnAgent } = await import('../src/routes/spawn-handlers.js');
const { startCoordinatorWsClient, resetCoordinatorWsClient } =
  await import('../src/coordinator-ws.js');
const { getCoordinatorCertPem } = await import('../src/coordinator-trust.js');
const { logger } = await import('../src/logger.js');
const { triggerCoordinatorSync } = await import('../src/routes/context.js');
const { getBeaconInfo, setBeaconInfo } = await import('../src/beacon-info.js');

type SpawnResults = Awaited<ReturnType<typeof handleSpawnAgent>>;

/**
 * The client's connect path is async (it reloads the trust state before the
 * socket opens), so a caller must let the microtask queue drain before it can
 * observe the constructed socket. Microtasks are unaffected by fake timers.
 */
async function flushMicrotasks(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

describe('beacon reverse-channel client', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    FakeWebSocket.instances = [];
    FakeWebSocket.lastOptions = undefined;
    trust.state.pin = 'initial-pem';
    // setBeaconInfo resets coordinatorLink to its default, so each test
    // starts from "no coordinator observed yet".
    setBeaconInfo({
      id: 'unknown',
      name: 'unknown',
      coordinatorHost: null,
      coordinatorPort: null,
    });
  });

  afterEach(() => {
    resetCoordinatorWsClient();
  });

  async function startClient(
    url = 'https://coord.test:3456'
  ): Promise<FakeWebSocket> {
    startCoordinatorWsClient(url);
    await flushMicrotasks();
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) {
      throw new Error('client did not construct a WebSocket');
    }
    return ws;
  }

  function respond(ws: FakeWebSocket, payload: unknown) {
    ws.emit('message', Buffer.from(JSON.stringify(payload)));
  }

  /** Resolve when the client writes its response payload to the socket. */
  function nextResponse(ws: FakeWebSocket): Promise<string> {
    const original = ws.send.bind(ws);
    return new Promise(resolve => {
      ws.send = (data: string, cb?: (err?: Error) => void) => {
        original(data, cb);
        resolve(data);
      };
    });
  }

  it('dispatches spawn commands to the handler and replies with its status', async () => {
    const ws = await startClient();
    (handleSpawnAgent as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 202,
      body: { spawnId: 's-1', status: 'spawning' },
    } as SpawnResults);

    const responsePromise = nextResponse(ws);
    respond(ws, {
      type: 'command',
      id: 'r1',
      command: 'spawn',
      payload: { personaId: 'p1' },
    });

    const response = JSON.parse(await responsePromise) as {
      type: string;
      id: string;
      ok: boolean;
      status: number;
      body: unknown;
    };
    expect(response).toEqual({
      type: 'response',
      id: 'r1',
      ok: true,
      status: 202,
      body: { spawnId: 's-1', status: 'spawning' },
    });
    expect(handleSpawnAgent).toHaveBeenCalledWith({ personaId: 'p1' });
  });

  it('replies ok:false with the handler status for app-level errors', async () => {
    const ws = await startClient();
    (handleSpawnAgent as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      status: 404,
      body: { error: 'persona not found' },
    } as SpawnResults);

    const responsePromise = nextResponse(ws);
    respond(ws, { type: 'command', id: 'r2', command: 'spawn', payload: {} });

    const response = JSON.parse(await responsePromise) as {
      ok: boolean;
      status: number;
    };
    expect(response.ok).toBe(false);
    expect(response.status).toBe(404);
  });

  it('replies ok:false status 500 when the handler throws', async () => {
    const ws = await startClient();
    (handleSpawnAgent as ReturnType<typeof vi.fn>).mockRejectedValueOnce(
      new Error('boom')
    );

    const responsePromise = nextResponse(ws);
    respond(ws, { type: 'command', id: 'r3', command: 'spawn', payload: {} });

    const response = JSON.parse(await responsePromise) as {
      ok: boolean;
      status: number;
      body: { error?: string };
    };
    expect(response.ok).toBe(false);
    expect(response.status).toBe(500);
    expect(response.body.error).toBe('boom');
  });

  it('answers 400 for unknown commands', async () => {
    const ws = await startClient();

    const responsePromise = nextResponse(ws);
    respond(ws, { type: 'command', id: 'r4', command: 'doesNotExist' });

    const response = JSON.parse(await responsePromise) as {
      ok: boolean;
      status: number;
      body: { error?: string };
    };
    expect(response.ok).toBe(false);
    expect(response.status).toBe(400);
    expect(response.body.error).toContain('Unknown command');
  });

  it('handles a configChanged nudge by re-pulling coordinator config', async () => {
    const ws = await startClient();
    (triggerCoordinatorSync as ReturnType<typeof vi.fn>).mockClear();
    (triggerCoordinatorSync as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: true,
    });

    const responsePromise = nextResponse(ws);
    respond(ws, { type: 'command', id: 'r5', command: 'configChanged' });

    const response = JSON.parse(await responsePromise) as {
      ok: boolean;
      status: number;
    };
    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(triggerCoordinatorSync).toHaveBeenCalledTimes(1);
  });

  it('logs the coordinator URL and client-certificate presence on connect', async () => {
    await startClient('https://coord.test:3456');
    const connectLog = (logger.info as ReturnType<typeof vi.fn>).mock.calls
      .map(call => String(call[0]))
      .find(msg => msg.includes('Connecting to coordinator reverse channel'));
    expect(connectLog).toContain('(client certificate: ABSENT)');
  });

  it('logs a present client certificate when an identity is supplied', async () => {
    startCoordinatorWsClient('https://coord.test:3456', {
      certPem: 'cert',
      keyPem: 'key',
    });
    await flushMicrotasks();
    const connectLog = (logger.info as ReturnType<typeof vi.fn>).mock.calls
      .map(call => String(call[0]))
      .find(msg => msg.includes('Connecting to coordinator reverse channel'));
    expect(connectLog).toContain('(client certificate: present)');
  });

  it('pins the coordinator certificate PEM as ca with no rejectUnauthorized write', async () => {
    trust.state.pin =
      '-----BEGIN CERTIFICATE-----\ncoordinator\n-----END CERTIFICATE-----';
    await startClient('https://coord.test:3456');
    expect(FakeWebSocket.lastOptions).toMatchObject({ ca: trust.state.pin });
    expect(FakeWebSocket.lastOptions).not.toHaveProperty('rejectUnauthorized');
    expect(FakeWebSocket.lastOptions?.checkServerIdentity).toBeInstanceOf(
      Function
    );
  });

  it('resets reconnect backoff after a successful open', async () => {
    vi.useFakeTimers();
    try {
      // Two consecutive failures back the reconnect delay up to 2s.
      await startClient('https://coord.test:3456');
      expect(FakeWebSocket.instances).toHaveLength(1);
      FakeWebSocket.instances[0].emit('close');
      await vi.advanceTimersByTimeAsync(1000);
      await flushMicrotasks();
      expect(FakeWebSocket.instances).toHaveLength(2);
      FakeWebSocket.instances[1].emit('close');
      await vi.advanceTimersByTimeAsync(2000);
      await flushMicrotasks();
      expect(FakeWebSocket.instances).toHaveLength(3);

      // A successful open resets the backoff: the next close reconnects
      // after the 1s floor again, not an exponentially larger delay.
      FakeWebSocket.instances[2].emit('open');
      FakeWebSocket.instances[2].emit('close');
      await vi.advanceTimersByTimeAsync(999);
      await flushMicrotasks();
      expect(FakeWebSocket.instances).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      await flushMicrotasks();
      expect(FakeWebSocket.instances).toHaveLength(4);
    } finally {
      vi.useRealTimers();
    }
  });

  it('handles a fragmentsChanged nudge by re-pulling coordinator state', async () => {
    const ws = await startClient();
    (triggerCoordinatorSync as ReturnType<typeof vi.fn>).mockClear();
    (triggerCoordinatorSync as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
      success: true,
    });

    const responsePromise = nextResponse(ws);
    respond(ws, { type: 'command', id: 'r6', command: 'fragmentsChanged' });

    const response = JSON.parse(await responsePromise) as {
      ok: boolean;
      status: number;
    };
    expect(response.ok).toBe(true);
    expect(response.status).toBe(200);
    expect(triggerCoordinatorSync).toHaveBeenCalledTimes(1);
  });

  // The three coordinator-link tests below fail when the matching
  // `publishLinkState()` call site is reverted: the state would then stay at
  // its default across the open/close/stop transitions each one asserts.
  it('reports the coordinator link as connected while the socket is open', async () => {
    await startClient('https://coord.test:3456');
    const ws = FakeWebSocket.instances.at(-1);
    if (!ws) throw new Error('no WebSocket constructed');

    // Configured the moment the client starts, but not connected while the
    // socket is still being constructed.
    expect(getBeaconInfo().coordinatorLink).toEqual({
      configured: true,
      connected: false,
    });

    ws.emit('open');
    expect(getBeaconInfo().coordinatorLink).toEqual({
      configured: true,
      connected: true,
    });
  });

  it('reports the coordinator link as disconnected after close', async () => {
    const ws = await startClient('https://coord.test:3456');
    ws.emit('open');
    expect(getBeaconInfo().coordinatorLink.connected).toBe(true);

    ws.emit('close');
    expect(getBeaconInfo().coordinatorLink.connected).toBe(false);
  });

  it('reports the coordinator link as disconnected after stop', async () => {
    const ws = await startClient('https://coord.test:3456');
    ws.emit('open');
    expect(getBeaconInfo().coordinatorLink.connected).toBe(true);

    resetCoordinatorWsClient();
    expect(getBeaconInfo().coordinatorLink.configured).toBe(true);
    expect(getBeaconInfo().coordinatorLink.connected).toBe(false);
  });

  it('re-reads the trust state on reconnect and presents the new pin', async () => {
    vi.useFakeTimers();
    try {
      trust.state.pin = 'pem-A';
      const ws1 = await startClient('https://coord.test:3456');
      expect(ws1.options?.ca).toBe('pem-A');
      expect(trust.reload).toHaveBeenCalledTimes(1);

      // The one-shot redeem rewrote the trust file: the reload picks up pem-B.
      trust.reload.mockImplementationOnce(async () => {
        trust.state.pin = 'pem-B';
      });
      ws1.emit('close');
      await vi.advanceTimersByTimeAsync(1000);
      await flushMicrotasks();

      const ws2 = FakeWebSocket.instances.at(-1);
      expect(ws2).not.toBe(ws1);
      expect(ws2?.options?.ca).toBe('pem-B');
      expect(trust.reload).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('the pin the WS client uses on reconnect equals getCoordinatorCertPem()', async () => {
    vi.useFakeTimers();
    try {
      trust.state.pin = 'pem-A';
      const ws1 = await startClient('https://coord.test:3456');
      expect(ws1.options?.ca).toBe('pem-A');

      // The trust module OWNS the pin; the WS client must hold no copy of its
      // own. After a reconnect the value it uses must equal the live getter.
      // A second module-level copy, captured at start, would present pem-A
      // here and break the equality.
      trust.state.pin = 'pem-B';
      ws1.emit('close');
      await vi.advanceTimersByTimeAsync(1000);
      await flushMicrotasks();

      const ws2 = FakeWebSocket.instances.at(-1);
      expect(ws2).not.toBe(ws1);
      expect(ws2?.options?.ca).toBe(getCoordinatorCertPem());
      expect(ws2?.options?.ca).toBe('pem-B');
    } finally {
      vi.useRealTimers();
    }
  });
});

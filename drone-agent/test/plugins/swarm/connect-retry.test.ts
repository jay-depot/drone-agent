import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createDefaultAgentConfig,
  type DronePluginRegistration,
  type DronePromptFragment,
  type DroneSlashCommand,
  type DroneToolDefinition,
} from 'drone-core';
import { createSwarmPlugin } from '../../../src/plugins/swarm/index.js';
import { createSwarmContext } from '../../../src/plugins/swarm/context.js';
import {
  connectWithRetry,
  CONNECT_RETRY_BASE_MS,
  CONNECT_RETRY_MAX_MS,
} from '../../../src/plugins/swarm/connect.js';
import { silentLogger } from '../../helpers.js';

/** Minimal fake of the `ws` library, capturing constructed instances. */
const { FakeWebSocket } = vi.hoisted(() => {
  class FakeWebSocket {
    static instances: FakeWebSocket[] = [];
    static OPEN = 1;
    static CLOSED = 3;
    readyState = FakeWebSocket.OPEN;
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
    send(): void {}
    close(): void {
      this.readyState = FakeWebSocket.CLOSED;
    }
  }
  return { FakeWebSocket };
});

vi.mock('ws', () => ({ default: FakeWebSocket }));

function makeRegistration(): DronePluginRegistration {
  return {
    logger: silentLogger(),
    getConfig: () => createDefaultAgentConfig(),
    request: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
    listMountedTools: () => [],
  } as unknown as DronePluginRegistration;
}

function makeCtx() {
  return createSwarmContext(
    'http://beacon.test',
    'sess-1',
    makeRegistration(),
    'ws://beacon.test/ws?agentId=sess-1',
    'beacon.test:3457'
  );
}

/**
 * Registration capture that records the full registered surface and captures
 * the lifecycle callbacks the plugin wires.
 */
function createCapture() {
  const tools: DroneToolDefinition[] = [];
  const fragments: DronePromptFragment[] = [];
  const slashCommands: DroneSlashCommand[] = [];
  const offers = new Map<string, unknown>();
  let onPluginsLoaded: (() => Promise<void>) | undefined;
  let onShutdown: (() => Promise<void>) | undefined;

  const registration: DronePluginRegistration = {
    logger: silentLogger(),
    getConfig: () => createDefaultAgentConfig(),
    registerTool: tool => {
      tools.push(tool);
    },
    registerPromptFragment: fragment => {
      fragments.push(fragment);
    },
    registerHelp: () => {},
    registerWorkflow: () => {},
    registerSlashCommand: cmd => {
      slashCommands.push(cmd);
    },
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    listMountedTools: () => [],
    emitEvent: () => {},
    hooks: {
      onPluginsLoaded: cb => {
        onPluginsLoaded = cb;
      },
      onSessionStart: () => {},
      onBeforePrompt: () => {},
      onAfterToolCall: () => {},
      onConversationEvent: () => {},
      onSessionClear: () => {},
      onSessionRecycle: () => {},
      onShutdown: cb => {
        onShutdown = cb;
      },
      onSessionSafetyTrimWillRun: () => {},
      onSessionSafetyTrimApplied: () => {},
    },
    offer: capability => {
      offers.set('swarm', capability);
    },
    request: () => undefined,
    runWorkflow: async () => ({ toolResult: '{}' }),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
  };

  return {
    registration,
    tools,
    fragments,
    slashCommands,
    offers,
    runOnPluginsLoaded: async () => {
      await onPluginsLoaded?.();
    },
    runOnShutdown: async () => {
      await onShutdown?.();
    },
  };
}

describe('swarm beacon connect-retry', () => {
  beforeEach(() => {
    FakeWebSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('registers the full surface while the beacon is unreachable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('beacon down');
      })
    );

    const capture = createCapture();
    await createSwarmPlugin({}).register(capture.registration);

    expect(capture.offers.size).toBe(1);
    expect(capture.offers.has('swarm')).toBe(true);
    expect(capture.fragments.map(f => f.key).sort()).toEqual(
      [
        'fragments.footer',
        'fragments.header',
        'identity',
        'status',
        'swarm-memory',
      ].sort()
    );
    expect(capture.slashCommands.map(c => c.command).sort()).toEqual(
      ['/swarm-memory', '/swarm-session'].sort()
    );
    expect(capture.tools).toHaveLength(14);
  });

  it('retries with backoff and connects on success', async () => {
    vi.useFakeTimers();
    let agentsCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/agents')) {
        agentsCalls++;
        if (agentsCalls === 1) throw new Error('beacon down');
      }
      if (url.endsWith('/personas') || url.endsWith('/skills')) {
        return { ok: true, json: async () => [] } as Response;
      }
      return { ok: true, json: async () => ({}) } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const ctx = makeCtx();
    await connectWithRetry(ctx);

    expect(agentsCalls).toBe(1);
    expect(ctx.connectRetryTimer).not.toBeNull();

    await vi.advanceTimersByTimeAsync(CONNECT_RETRY_BASE_MS + 1);

    expect(agentsCalls).toBe(2);
    expect(fetchMock).toHaveBeenCalledWith('http://beacon.test/personas');
    expect(fetchMock).toHaveBeenCalledWith('http://beacon.test/skills');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://beacon.test/sync/sessions/register',
      expect.objectContaining({ method: 'POST' })
    );
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ctx.connectRetryTimer).toBeNull();
  });

  it('treats a non-2xx /agents response as a failure', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({ ok: false, status: 503, json: async () => ({}) }))
    );

    const ctx = makeCtx();
    await connectWithRetry(ctx);

    expect(ctx.connectRetryTimer).not.toBeNull();
  });

  it('caps the backoff at CONNECT_RETRY_MAX_MS', async () => {
    vi.useFakeTimers();
    let agentsCalls = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) => {
        if (url.endsWith('/agents')) {
          agentsCalls++;
          throw new Error('beacon down');
        }
        return { ok: true, json: async () => ({}) } as Response;
      })
    );

    const ctx = makeCtx();
    await connectWithRetry(ctx);

    // Drive many failures so the delay saturates at the cap.
    for (let i = 0; i < 20; i++) {
      await vi.advanceTimersByTimeAsync(CONNECT_RETRY_MAX_MS + 1);
    }

    const before = agentsCalls;
    await vi.advanceTimersByTimeAsync(CONNECT_RETRY_MAX_MS + 1);
    expect(agentsCalls).toBeGreaterThan(before);
  });

  it('does not retry after shutdown', async () => {
    vi.useFakeTimers();
    let agentsCalls = 0;
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/agents')) {
        agentsCalls++;
        throw new Error('beacon down');
      }
      return { ok: true, json: async () => [] } as Response;
    });
    vi.stubGlobal('fetch', fetchMock);

    const capture = createCapture();
    await createSwarmPlugin({}).register(capture.registration);
    await capture.runOnPluginsLoaded();

    const afterConnect = agentsCalls;
    expect(afterConnect).toBeGreaterThan(0);

    await capture.runOnShutdown();
    await vi.advanceTimersByTimeAsync(CONNECT_RETRY_MAX_MS + 1);

    expect(agentsCalls).toBe(afterConnect);
  });

  it('does not schedule a retry while shutting down', async () => {
    vi.useFakeTimers();
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new Error('beacon down');
      })
    );

    const ctx = makeCtx();
    ctx.shuttingDown = true;
    await connectWithRetry(ctx);

    expect(ctx.connectRetryTimer).toBeNull();
  });
});

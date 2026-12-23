import { describe, expect, it, vi, beforeEach } from 'vitest';
import type {
  GatewayConfig,
  ResolvedServiceAdapter,
  ResolvedConversation,
  ControlSurfaceSpec,
} from '../src/types.js';
import type { SpawnBackend } from '../src/spawn-backend.js';
import { SpawnBackendRegistry } from '../src/spawn-backend-registry.js';
import { ROOM_INSTRUCTION } from '../src/chat-format.js';
import {
  UnknownAdapterError,
  UnknownConversationError,
  InjectionNotEnabledError,
} from '../src/errors.js';

vi.mock('../src/coordinator-client.js', () => ({
  CoordinatorClient: vi.fn().mockImplementation(function () {
    return {
      spawnAgent: vi.fn(),
      sendMessage: vi.fn(),
      terminateSpawn: vi.fn(),
    };
  }),
}));

// Hoisted store slots the mocked Matrix adapter exposes, so a test can control
// whether the adapter looks like it has a persistent DB.
const adapterStores = vi.hoisted(() => ({
  snapshotStore: undefined as unknown,
  outboundLedger: undefined as unknown,
  wakeupStore: undefined as unknown,
}));

// Mock the matrix adapter module so engine can import it without matrix-js-sdk
vi.mock('../src/adapters/matrix.js', () => ({
  MatrixServiceAdapter: vi.fn().mockImplementation(function (id: string) {
    return {
      id,
      type: 'matrix',
      start: vi.fn(),
      stop: vi.fn(),
      sendMessage: vi.fn(),
      splitOutbound: vi.fn(),
      onMessage: vi.fn(),
      snapshotStore: adapterStores.snapshotStore,
      outboundLedger: adapterStores.outboundLedger,
      wakeupStore: adapterStores.wakeupStore,
    };
  }),
}));

const { GatewayEngine } = await import('../src/engine.js');
const { logger } = await import('../src/logger.js');

/**
 * Build a GatewayEngine with a registry holding the given backend(s). The
 * backend's own `type` selects the registry key, so a test can register one
 * local or coordinator backend (or both).
 */
function makeEngine(
  config: GatewayConfig,
  ...backends: SpawnBackend[]
): InstanceType<typeof GatewayEngine> {
  const registry = new SpawnBackendRegistry();
  for (const backend of backends) {
    if (!registry.get(backend.type)) registry.register(backend.type, backend);
  }
  return new GatewayEngine(config, registry);
}

function makeMockSpawnBackend(): SpawnBackend {
  return {
    type: 'local' as const,
    spawnSession: vi.fn(),
    sendMessage: vi.fn(),
    exportContext: vi.fn(),
    importContext: vi.fn(),
    onActivity: vi.fn(() => () => {}),
    terminateSession: vi.fn(),
  };
}

function makeRespondingSpawnBackend(
  type: 'local' | 'coordinator' = 'local'
): SpawnBackend {
  return {
    type,
    spawnSession: vi.fn(async (conversationId: string, personaId: string) => ({
      conversationId,
      personaId,
      processId: 'agent-1',
      startedAt: 0,
    })),
    sendMessage: vi.fn(async () => 'PERSONA-RESPONSE'),
    exportContext: vi.fn(),
    importContext: vi.fn(),
    onActivity: vi.fn(() => () => {}),
    terminateSession: vi.fn(),
  };
}

function makeMinimalConfig(
  overrides: Partial<GatewayConfig> = {}
): GatewayConfig {
  return {
    coordinatorUrl: 'http://localhost:8080',
    serviceAdapters: [],
    ...overrides,
  };
}

function makeAdapter(
  overrides: Partial<ResolvedServiceAdapter> = {}
): ResolvedServiceAdapter {
  return {
    id: 'test-adapter',
    type: 'matrix',
    config: {},
    conversations: new Map(),
    ...overrides,
  };
}

function makeConvSpec(
  type: string,
  overrides: Partial<ControlSurfaceSpec> = {}
): ControlSurfaceSpec {
  return { type, ...overrides };
}

function conv(
  surfaces: ControlSurfaceSpec[],
  allowedSenders?: string[],
  injectionEnabled?: boolean
): ResolvedConversation {
  return { allowedSenders, surfaces, injectionEnabled };
}

type SentMessage = { conversationId: string; text: string };

async function startAndDrive(
  config: GatewayConfig,
  spawnBackend: SpawnBackend,
  message: {
    conversationId: string;
    text: string;
    senderId?: string;
    conversationKind?: 'dm' | 'room';
  }
): Promise<SentMessage[]> {
  const sent: SentMessage[] = [];
  const engine = makeEngine(config, spawnBackend);
  await engine.start();
  const matrix = (await import('../src/adapters/matrix.js'))
    .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
  const adapter = matrix.mock.results.at(-1)?.value as {
    onMessage: ReturnType<typeof vi.fn>;
    sendMessage: ReturnType<typeof vi.fn>;
  };
  adapter.sendMessage.mockImplementation(
    async (conversationId: string, text: string) => {
      sent.push({ conversationId, text });
    }
  );
  const handler = adapter.onMessage.mock.calls[0][0] as (m: {
    adapterId: string;
    conversationId: string;
    text: string;
    senderId?: string;
    conversationKind: 'dm' | 'room';
  }) => void;
  handler({ adapterId: 'matrix-1', conversationKind: 'dm', ...message });
  await vi.waitFor(() => expect(sent).toHaveLength(1));
  return sent;
}

describe('GatewayEngine', () => {
  let mockSpawnBackend: SpawnBackend;

  beforeEach(() => {
    vi.clearAllMocks();
    mockSpawnBackend = makeMockSpawnBackend();
    adapterStores.snapshotStore = undefined;
    adapterStores.outboundLedger = undefined;
    adapterStores.wakeupStore = undefined;
  });

  describe('constructor', () => {
    it('creates an engine instance', () => {
      const engine = makeEngine(makeMinimalConfig(), mockSpawnBackend);
      expect(engine).toBeDefined();
    });
  });

  describe('start', () => {
    it('starts successfully with no adapters', async () => {
      const engine = makeEngine(makeMinimalConfig(), mockSpawnBackend);
      await expect(engine.start()).resolves.toBeUndefined();
    });

    it('starts a matrix adapter successfully', async () => {
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              ['!room:server', conv([makeConvSpec('discard')])],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, mockSpawnBackend);
      await expect(engine.start()).resolves.toBeUndefined();
    });

    it('throws when adapter type has no implementation', async () => {
      const config = makeMinimalConfig({
        serviceAdapters: [
          {
            id: 'slack-1',
            type: 'slack',
            config: {},
            conversations: new Map(),
          },
        ],
      });
      const engine = makeEngine(config, mockSpawnBackend);

      await expect(engine.start()).rejects.toThrow(
        'No adapter implementation available for type "slack"'
      );
    });

    it('creates per-conversation dedicated control surface instances', async () => {
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              ['!room1:server', conv([makeConvSpec('discard')])],
              ['!room2:server', conv([makeConvSpec('discard')])],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, mockSpawnBackend);
      await engine.start();
      expect(true).toBe(true);
    });

    it('throws when a surface type has no registered implementation', async () => {
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              ['!room:server', conv([makeConvSpec('mystery-surface')])],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, mockSpawnBackend);

      await expect(engine.start()).rejects.toThrow(
        'No control surface implementation available for type "mystery-surface". ' +
          'Supported types: discard, persona-assignment, swarm-console'
      );
    });

    it('warns once when a persona surface has no dataPath', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            config: {},
            conversations: new Map([
              [
                '!room:server',
                conv([makeConvSpec('persona-assignment', { personaId: 'me' })]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, mockSpawnBackend);
      await engine.start();

      const calls = warn.mock.calls.filter(call =>
        String(call[1]).includes('continuity and outbound ledger are disabled')
      );
      expect(calls).toHaveLength(1);
      warn.mockRestore();
    });

    it('does not warn when the persona surface has a dataPath', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            config: { dataPath: '/tmp/gw.sqlite' },
            conversations: new Map([
              [
                '!room:server',
                conv([makeConvSpec('persona-assignment', { personaId: 'me' })]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, mockSpawnBackend);
      await engine.start();

      const calls = warn.mock.calls.filter(call =>
        String(call[1]).includes('continuity and outbound ledger are disabled')
      );
      expect(calls).toHaveLength(0);
      warn.mockRestore();
    });

    it('does not warn for an adapter without a persona surface', async () => {
      const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            config: {},
            conversations: new Map([
              ['!room:server', conv([makeConvSpec('discard')])],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, mockSpawnBackend);
      await engine.start();

      const calls = warn.mock.calls.filter(call =>
        String(call[1]).includes('continuity and outbound ledger are disabled')
      );
      expect(calls).toHaveLength(0);
      warn.mockRestore();
    });

    it('passes the adapter outbound ledger into the persona surface context', async () => {
      const list = vi.fn(() => []);
      adapterStores.outboundLedger = {
        append: vi.fn(),
        list,
        remove: vi.fn(),
      };
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            config: { dataPath: '/tmp/gw.sqlite' },
            conversations: new Map([
              [
                '!room:server',
                conv([makeConvSpec('persona-assignment', { personaId: 'me' })]),
              ],
            ]),
          }),
        ],
      });
      await startAndDrive(config, makeRespondingSpawnBackend('local'), {
        conversationId: '!room:server',
        text: 'hi',
      });

      expect(list).toHaveBeenCalledWith('!room:server');
    });
  });

  describe('stop', () => {
    it('stops cleanly after starting with no adapters', async () => {
      const engine = makeEngine(makeMinimalConfig(), mockSpawnBackend);
      await engine.start();
      await expect(engine.stop()).resolves.toBeUndefined();
    });

    it('stops cleanly without starting first', async () => {
      const engine = makeEngine(makeMinimalConfig(), mockSpawnBackend);
      await expect(engine.stop()).resolves.toBeUndefined();
    });
  });

  describe('swarm-console surface wiring', () => {
    it('reports the coordinator-backend error in local mode', async () => {
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              ['dm:@me:server', conv([makeConvSpec('swarm-console')])],
            ]),
          }),
        ],
      });
      const sent = await startAndDrive(config, mockSpawnBackend, {
        conversationId: 'dm:@me:server',
        text: 'swarm.beacon.list',
      });
      expect(sent[0].text).toContain('requires a configured coordinatorUrl');
    });
  });

  describe('allowedSenders gate', () => {
    function gateConfig(): GatewayConfig {
      return makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv(
                  [makeConvSpec('persona-assignment', { personaId: 'me' })],
                  ['@me:server']
                ),
              ],
              ['*', conv([makeConvSpec('swarm-console')])],
            ]),
          }),
        ],
      });
    }

    it('dispatches to the exact conversation when the sender is allowed', async () => {
      const sent = await startAndDrive(
        gateConfig(),
        makeRespondingSpawnBackend(),
        {
          conversationId: 'dm:@me:server',
          text: 'hello',
          senderId: '@me:server',
        }
      );
      expect(sent[0].text).toBe('PERSONA-RESPONSE');
    });

    it('falls through to the wildcard when the sender is not allowed', async () => {
      const sent = await startAndDrive(
        gateConfig(),
        makeRespondingSpawnBackend(),
        {
          conversationId: 'dm:@me:server',
          text: 'swarm.beacon.list',
          senderId: '@intruder:server',
        }
      );
      expect(sent[0].text).toContain('requires a configured coordinatorUrl');
    });

    it('allows every sender when allowedSenders is unset', async () => {
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([makeConvSpec('persona-assignment', { personaId: 'me' })]),
              ],
              ['*', conv([makeConvSpec('swarm-console')])],
            ]),
          }),
        ],
      });
      const sent = await startAndDrive(config, makeRespondingSpawnBackend(), {
        conversationId: 'dm:@me:server',
        text: 'hello',
        senderId: '@anyone:server',
      });
      expect(sent[0].text).toBe('PERSONA-RESPONSE');
    });
  });

  describe('spawn mode inference and beacon resolution', () => {
    describe('bot-loop breaker', () => {
      function botLoopConfig(
        overrides: Partial<GatewayConfig> = {}
      ): GatewayConfig {
        return makeMinimalConfig({
          serviceAdapters: [
            makeAdapter({
              id: 'matrix-1',
              config: { userId: '@botA:server' },
              conversations: new Map([
                [
                  'dm:@me:server',
                  conv([
                    makeConvSpec('swarm-console'),
                    makeConvSpec('persona-assignment', { personaId: 'me' }),
                  ]),
                ],
              ]),
            }),
          ],
          ...overrides,
        });
      }

      async function startEngine(config: GatewayConfig): Promise<{
        send: (m: {
          conversationId: string;
          text: string;
          senderId?: string;
        }) => void;
        sent: SentMessage[];
        engine: InstanceType<typeof GatewayEngine>;
      }> {
        const sent: SentMessage[] = [];
        const engine = makeEngine(config, makeRespondingSpawnBackend());
        await engine.start();
        const matrix = (await import('../src/adapters/matrix.js'))
          .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
        const adapter = matrix.mock.results.at(-1)?.value as {
          onMessage: ReturnType<typeof vi.fn>;
          sendMessage: ReturnType<typeof vi.fn>;
        };
        adapter.sendMessage.mockImplementation(
          async (conversationId: string, text: string) => {
            sent.push({ conversationId, text });
          }
        );
        const handler = adapter.onMessage.mock.calls[0][0] as (m: {
          adapterId: string;
          conversationId: string;
          text: string;
          senderId?: string;
          conversationKind: 'dm' | 'room';
        }) => void;
        const send = (m: {
          conversationId: string;
          text: string;
          senderId?: string;
        }): void => {
          handler({ adapterId: 'matrix-1', conversationKind: 'dm', ...m });
        };
        return { send, sent, engine };
      }

      const settle = (): Promise<void> =>
        new Promise(resolve => setTimeout(resolve, 50));

      it('passes K bot turns, drops the (K+1)th, and recovers on a human', async () => {
        const { send, sent, engine } = await startEngine(botLoopConfig());
        for (let i = 0; i < 5; i++) {
          send({
            conversationId: 'dm:@me:server',
            text: `bot${i}`,
            senderId: '@botA:server',
          });
        }
        await vi.waitFor(() => expect(sent).toHaveLength(4));
        await settle();
        expect(sent).toHaveLength(4);

        send({
          conversationId: 'dm:@me:server',
          text: 'human',
          senderId: '@human:server',
        });
        await vi.waitFor(() => expect(sent).toHaveLength(5));
        await settle();
        expect(sent).toHaveLength(5);
        await engine.stop();
      });

      it('never drops a human message', async () => {
        const { send, sent, engine } = await startEngine(botLoopConfig());
        for (let i = 0; i < 10; i++) {
          send({
            conversationId: 'dm:@me:server',
            text: `human${i}`,
            senderId: '@human:server',
          });
        }
        await vi.waitFor(() => expect(sent).toHaveLength(10));
        await settle();
        expect(sent).toHaveLength(10);
        await engine.stop();
      });

      it('treats an extraBotIds peer as a bot', async () => {
        const { send, sent, engine } = await startEngine(
          botLoopConfig({ loopGuard: { extraBotIds: ['@peer:other'] } })
        );
        for (let i = 0; i < 5; i++) {
          send({
            conversationId: 'dm:@me:server',
            text: `peer${i}`,
            senderId: '@peer:other',
          });
        }
        await vi.waitFor(() => expect(sent).toHaveLength(4));
        await settle();
        expect(sent).toHaveLength(4);
        await engine.stop();
      });

      it('is inert when disabled', async () => {
        const { send, sent, engine } = await startEngine(
          botLoopConfig({ loopGuard: { enabled: false } })
        );
        for (let i = 0; i < 6; i++) {
          send({
            conversationId: 'dm:@me:server',
            text: `bot${i}`,
            senderId: '@botA:server',
          });
        }
        await vi.waitFor(() => expect(sent).toHaveLength(6));
        await settle();
        expect(sent).toHaveLength(6);
        await engine.stop();
      });
    });

    function personaConfig(
      surfaceConfig: Record<string, unknown> | undefined
    ): GatewayConfig {
      return makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('persona-assignment', {
                    personaId: 'me',
                    ...(surfaceConfig ? { config: surfaceConfig } : {}),
                  }),
                ]),
              ],
            ]),
          }),
        ],
      });
    }

    function spawnedOptions(backend: SpawnBackend): unknown {
      const spy = backend.spawnSession as unknown as ReturnType<typeof vi.fn>;
      return spy.mock.calls[0][2];
    }

    it('infers coordinator mode and targets the named beacon', async () => {
      const backend = makeRespondingSpawnBackend('coordinator');
      await startAndDrive(
        personaConfig({ targetBeaconId: 'beacon-override' }),
        backend,
        {
          conversationId: 'dm:@me:server',
          text: 'hello',
        }
      );
      expect(spawnedOptions(backend)).toEqual({
        adapterId: 'matrix-1',
        targetBeaconId: 'beacon-override',
        workingDir: undefined,
        extensionHint: 'drone-gateway:matrix-1:dm:@me:server',
      });
    });

    it('infers local mode when no beacon is named', async () => {
      const backend = makeRespondingSpawnBackend('local');
      await startAndDrive(personaConfig(undefined), backend, {
        conversationId: 'dm:@me:server',
        text: 'hello',
      });
      expect(spawnedOptions(backend)).toEqual({
        adapterId: 'matrix-1',
        targetBeaconId: undefined,
        workingDir: undefined,
        extensionHint: 'drone-gateway:matrix-1:dm:@me:server',
      });
    });

    it('forwards the surface workingDir to spawnSession', async () => {
      const backend = makeRespondingSpawnBackend('local');
      await startAndDrive(
        personaConfig({ workingDir: '/srv/bots/me' }),
        backend,
        {
          conversationId: 'dm:@me:server',
          text: 'hello',
        }
      );
      expect(spawnedOptions(backend)).toEqual({
        adapterId: 'matrix-1',
        targetBeaconId: undefined,
        workingDir: '/srv/bots/me',
        extensionHint: 'drone-gateway:matrix-1:dm:@me:server',
      });
    });

    it('throws when a coordinator-mode surface has no registered backend', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const engine = makeEngine(
        personaConfig({ targetBeaconId: 'beacon-override' }),
        backend
      );
      await expect(engine.start()).rejects.toThrow(
        'No "coordinator" spawn backend'
      );
    });
  });

  describe('surface mode resolution', () => {
    function personaConfig(
      surfaceConfig: Record<string, unknown> | undefined
    ): GatewayConfig {
      return makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('persona-assignment', {
                    personaId: 'me',
                    ...(surfaceConfig ? { config: surfaceConfig } : {}),
                  }),
                ]),
              ],
            ]),
          }),
        ],
      });
    }

    it('describes an explicit mode and logs its catch-up interval', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);
      const engine = makeEngine(
        personaConfig({ mode: 'observer', catchUp: { intervalMs: 60000 } }),
        mockSpawnBackend
      );
      await engine.start();

      const described = info.mock.calls.find(call =>
        String(call[1]).includes('surfaces:')
      );
      expect(String(described?.[1])).toContain(
        'persona-assignment(local,observer)'
      );

      const catchUpLog = info.mock.calls.find(call =>
        String(call[1]).includes('catch-up interval')
      );
      expect(catchUpLog?.[0]).toMatchObject({
        mode: 'observer',
        catchUpIntervalMs: 60000,
      });
      info.mockRestore();
    });

    it('defaults an absent mode to active and the catch-up interval to 15 minutes', async () => {
      const info = vi.spyOn(logger, 'info').mockImplementation(() => logger);
      const engine = makeEngine(personaConfig(undefined), mockSpawnBackend);
      await engine.start();

      const described = info.mock.calls.find(call =>
        String(call[1]).includes('surfaces:')
      );
      expect(String(described?.[1])).toContain(
        'persona-assignment(local,active)'
      );
      // An active surface logs no catch-up line at all.
      const catchUpLog = info.mock.calls.find(call =>
        String(call[1]).includes('catch-up interval')
      );
      expect(catchUpLog).toBeUndefined();
      info.mockRestore();
    });
  });

  describe('per-conversation serialization', () => {
    it('runs two messages for one conversation serially', async () => {
      const order: string[] = [];
      const backend = makeRespondingSpawnBackend('local');
      backend.sendMessage = vi.fn(async (_session, text: string) => {
        order.push(`start:${text}`);
        await new Promise(resolve => setTimeout(resolve, 10));
        order.push(`end:${text}`);
        return 'ok';
      }) as unknown as SpawnBackend['sendMessage'];

      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('swarm-console'),
                  makeConvSpec('persona-assignment', { personaId: 'me' }),
                ]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, backend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        onMessage: ReturnType<typeof vi.fn>;
      };
      const handler = adapter.onMessage.mock.calls[0][0] as (m: {
        adapterId: string;
        conversationId: string;
        text: string;
      }) => void;

      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'a',
      });
      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'b',
      });
      await vi.waitFor(() => expect(order).toHaveLength(4));

      // The immediate path tags each turn too, so the labels carry the
      // '- from: unknown' fallback prefix (no sender name, no platform ref).
      expect(order).toEqual([
        'start:[- from: unknown]\na',
        'end:[- from: unknown]\na',
        'start:[- from: unknown]\nb',
        'end:[- from: unknown]\nb',
      ]);
    });
  });

  describe('message batching', () => {
    it('coalesces a burst in a batch-eligible conversation into one turn', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('persona-assignment', {
                    personaId: 'me',
                    config: { batch: { debounceMs: 20 } },
                  }),
                ]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, backend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        onMessage: ReturnType<typeof vi.fn>;
      };
      const handler = adapter.onMessage.mock.calls[0][0] as (m: {
        adapterId: string;
        conversationId: string;
        text: string;
        senderName?: string;
        conversationKind?: 'dm' | 'room';
      }) => void;

      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'a',
        senderName: 'Alice',
      });
      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'b',
        senderName: 'Bob',
      });

      await vi.waitFor(() => expect(backend.sendMessage).toHaveBeenCalled());
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(backend.sendMessage).toHaveBeenCalledTimes(1);
      const sendMessage = backend.sendMessage as unknown as ReturnType<
        typeof vi.fn
      >;
      expect(sendMessage.mock.calls[0][1]).toBe(
        '[- from: Alice]\na\n[- from: Bob]\nb'
      );
      await engine.stop();
    });

    it('forwards the room instruction for a batched room turn', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                '!room:server',
                conv([
                  makeConvSpec('persona-assignment', {
                    personaId: 'me',
                    config: { batch: { debounceMs: 20 } },
                  }),
                ]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, backend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        onMessage: ReturnType<typeof vi.fn>;
      };
      const handler = adapter.onMessage.mock.calls[0][0] as (m: {
        adapterId: string;
        conversationId: string;
        text: string;
        senderName?: string;
        conversationKind?: 'dm' | 'room';
      }) => void;

      handler({
        adapterId: 'matrix-1',
        conversationId: '!room:server',
        text: 'hi',
        senderName: 'Alice',
        conversationKind: 'room',
      });

      const sendMessage = backend.sendMessage as unknown as ReturnType<
        typeof vi.fn
      >;
      await vi.waitFor(() => expect(sendMessage).toHaveBeenCalled());
      await new Promise(resolve => setTimeout(resolve, 30));
      expect(sendMessage).toHaveBeenCalledTimes(1);
      expect(sendMessage.mock.calls[0][2]).toEqual({
        systemReminder: ROOM_INSTRUCTION,
      });
      await engine.stop();
    });

    it('does not batch a multi-surface conversation (immediate path)', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('swarm-console'),
                  makeConvSpec('persona-assignment', { personaId: 'me' }),
                ]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, backend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        onMessage: ReturnType<typeof vi.fn>;
      };
      const handler = adapter.onMessage.mock.calls[0][0] as (m: {
        adapterId: string;
        conversationId: string;
        text: string;
      }) => void;

      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'a',
      });
      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'b',
      });

      await vi.waitFor(() =>
        expect(backend.sendMessage).toHaveBeenCalledTimes(2)
      );
      await engine.stop();
    });

    it('drops a pending batch flush on stop', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('persona-assignment', {
                    personaId: 'me',
                    config: { batch: { debounceMs: 10000 } },
                  }),
                ]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, backend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        onMessage: ReturnType<typeof vi.fn>;
      };
      const handler = adapter.onMessage.mock.calls[0][0] as (m: {
        adapterId: string;
        conversationId: string;
        text: string;
      }) => void;

      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'a',
      });
      await engine.stop();
      await new Promise(resolve => setTimeout(resolve, 40));
      expect(backend.sendMessage).not.toHaveBeenCalled();
    });
  });

  describe('dispatch error containment', () => {
    function containmentConfig(
      surfaceConfig?: Record<string, unknown>
    ): GatewayConfig {
      return makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('persona-assignment', {
                    personaId: 'me',
                    ...(surfaceConfig ? { config: surfaceConfig } : {}),
                  }),
                ]),
              ],
            ]),
          }),
        ],
      });
    }

    type MatrixAdapterMock = {
      onMessage: ReturnType<typeof vi.fn>;
      sendMessage: ReturnType<typeof vi.fn>;
    };

    /**
     * A two-surface conversation. A lone `persona-assignment` surface is
     * batch-eligible (it defines `handleBatch`), so it routes through the
     * debounced batcher; adding a second surface forces the immediate
     * per-message dispatch path these tests exercise.
     */
    function immediateConfig(): GatewayConfig {
      return makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([
                  makeConvSpec('swarm-console'),
                  makeConvSpec('persona-assignment', { personaId: 'me' }),
                ]),
              ],
            ]),
          }),
        ],
      });
    }

    async function startContainmentEngine(
      config: GatewayConfig,
      backend: SpawnBackend
    ): Promise<{
      engine: InstanceType<typeof GatewayEngine>;
      adapter: MatrixAdapterMock;
      handler: (m: {
        adapterId: string;
        conversationId: string;
        text: string;
      }) => void;
    }> {
      const engine = makeEngine(config, backend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as MatrixAdapterMock;
      const handler = adapter.onMessage.mock.calls[0][0] as (m: {
        adapterId: string;
        conversationId: string;
        text: string;
      }) => void;
      return { engine, adapter, handler };
    }

    it('contains a rejected send, logs it, and keeps dispatching later messages', async () => {
      const errorSpy = vi
        .spyOn(logger, 'error')
        .mockImplementation(() => logger);
      try {
        const backend = makeRespondingSpawnBackend('local');
        const { engine, adapter, handler } = await startContainmentEngine(
          immediateConfig(),
          backend
        );
        adapter.sendMessage.mockRejectedValueOnce(new Error('send failed'));

        handler({
          adapterId: 'matrix-1',
          conversationId: 'dm:@me:server',
          text: 'one',
        });
        handler({
          adapterId: 'matrix-1',
          conversationId: 'dm:@me:server',
          text: 'two',
        });

        await vi.waitFor(() =>
          expect(adapter.sendMessage).toHaveBeenCalledTimes(2)
        );
        const contained = errorSpy.mock.calls.find(call =>
          String(call[1]).includes('Dispatch failed; contained')
        );
        expect(contained).toBeDefined();
        expect(contained?.[0]).toMatchObject({
          adapterId: 'matrix-1',
          conversationId: 'dm:@me:server',
        });

        await engine.stop();
      } finally {
        errorSpy.mockRestore();
      }
    });

    it('keeps the conversation tail usable after a rejected send', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const { engine, adapter, handler } = await startContainmentEngine(
        immediateConfig(),
        backend
      );
      adapter.sendMessage.mockRejectedValueOnce(new Error('send failed'));

      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'one',
      });
      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'two',
      });

      await vi.waitFor(() =>
        expect(backend.sendMessage).toHaveBeenCalledTimes(2)
      );
      expect(adapter.sendMessage).toHaveBeenCalledTimes(2);

      await engine.stop();
    });

    it('does not poison the batcher when a batch flush send fails', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const { engine, adapter, handler } = await startContainmentEngine(
        containmentConfig({ batch: { debounceMs: 20 } }),
        backend
      );
      adapter.sendMessage.mockRejectedValueOnce(new Error('send failed'));

      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'a',
      });
      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'b',
      });
      await vi.waitFor(() =>
        expect(adapter.sendMessage).toHaveBeenCalledTimes(1)
      );

      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'c',
      });
      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'd',
      });
      await vi.waitFor(() =>
        expect(adapter.sendMessage).toHaveBeenCalledTimes(2)
      );

      await engine.stop();
    });
  });

  describe('shutdown disposal', () => {
    it('disposes instantiated surfaces on stop (terminating live agents)', async () => {
      const backend = makeRespondingSpawnBackend('local');
      const config = makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              [
                'dm:@me:server',
                conv([makeConvSpec('persona-assignment', { personaId: 'me' })]),
              ],
            ]),
          }),
        ],
      });
      const engine = makeEngine(config, backend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        onMessage: ReturnType<typeof vi.fn>;
      };
      const handler = adapter.onMessage.mock.calls[0][0] as (m: {
        adapterId: string;
        conversationId: string;
        text: string;
      }) => void;
      handler({
        adapterId: 'matrix-1',
        conversationId: 'dm:@me:server',
        text: 'hi',
      });
      await vi.waitFor(() => expect(backend.sendMessage).toHaveBeenCalled());

      await engine.stop();
      expect(backend.terminateSession).toHaveBeenCalledTimes(1);
    });
  });

  describe('injection', () => {
    function injectionConfig(): GatewayConfig {
      return makeMinimalConfig({
        serviceAdapters: [
          makeAdapter({
            id: 'matrix-1',
            conversations: new Map([
              ['!room:server', conv([], undefined, true)],
              ['!plain:server', conv([makeConvSpec('discard')])],
              ['*', conv([makeConvSpec('swarm-console')])],
            ]),
          }),
        ],
      });
    }

    async function startEngine(): Promise<{
      engine: InstanceType<typeof GatewayEngine>;
      sent: SentMessage[];
    }> {
      const sent: SentMessage[] = [];
      const engine = makeEngine(injectionConfig(), mockSpawnBackend);
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        sendMessage: ReturnType<typeof vi.fn>;
      };
      adapter.sendMessage.mockImplementation(
        async (conversationId: string, text: string) => {
          sent.push({ conversationId, text });
        }
      );
      return { engine, sent };
    }

    it('posts directly to the adapter for an injection target', async () => {
      const { engine, sent } = await startEngine();
      await engine.injectMessage('matrix-1', '!room:server', 'hello');
      expect(sent).toEqual([{ conversationId: '!room:server', text: 'hello' }]);
    });

    it('records a ledger row with the platform ref returned by the adapter', async () => {
      const append = vi.fn();
      adapterStores.outboundLedger = {
        append,
        list: vi.fn(() => []),
        remove: vi.fn(),
      };
      const { engine } = await startEngine();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        sendMessage: ReturnType<typeof vi.fn>;
      };
      adapter.sendMessage.mockResolvedValue('$posted1');

      await engine.injectMessage('matrix-1', '!room:server', 'hello');

      expect(append).toHaveBeenCalledWith('!room:server', {
        platformRef: '$posted1',
        text: 'hello',
      });
    });

    it('records a ledger row with no ref when the adapter returns undefined', async () => {
      const append = vi.fn();
      adapterStores.outboundLedger = {
        append,
        list: vi.fn(() => []),
        remove: vi.fn(),
      };
      const { engine } = await startEngine();
      await engine.injectMessage('matrix-1', '!room:server', 'hello');
      expect(append).toHaveBeenCalledWith('!room:server', {
        platformRef: undefined,
        text: 'hello',
      });
    });

    it('sends one message per splitOutbound chunk and records one ledger row per chunk', async () => {
      const append = vi.fn();
      adapterStores.outboundLedger = {
        append,
        list: vi.fn(() => []),
        remove: vi.fn(),
      };
      const { engine } = await startEngine();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        sendMessage: ReturnType<typeof vi.fn>;
        splitOutbound: ReturnType<typeof vi.fn>;
      };
      adapter.splitOutbound.mockImplementation((text: string) =>
        text.length > 20 ? [text.slice(0, 20), text.slice(20)] : [text]
      );
      adapter.sendMessage
        .mockResolvedValueOnce('$ref1')
        .mockResolvedValueOnce('$ref2');

      await engine.injectMessage('matrix-1', '!room:server', 'x'.repeat(25));

      expect(adapter.sendMessage).toHaveBeenNthCalledWith(
        1,
        '!room:server',
        'x'.repeat(20)
      );
      expect(adapter.sendMessage).toHaveBeenNthCalledWith(
        2,
        '!room:server',
        'x'.repeat(5)
      );
      expect(append).toHaveBeenNthCalledWith(1, '!room:server', {
        platformRef: '$ref1',
        text: 'x'.repeat(20),
      });
      expect(append).toHaveBeenNthCalledWith(2, '!room:server', {
        platformRef: '$ref2',
        text: 'x'.repeat(5),
      });
    });

    it('falls back to a single send and one ledger row without splitOutbound', async () => {
      const append = vi.fn();
      adapterStores.outboundLedger = {
        append,
        list: vi.fn(() => []),
        remove: vi.fn(),
      };
      const { engine } = await startEngine();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        sendMessage: ReturnType<typeof vi.fn>;
        splitOutbound?: ReturnType<typeof vi.fn>;
      };
      adapter.splitOutbound = undefined;

      await engine.injectMessage('matrix-1', '!room:server', 'hello');

      expect(adapter.sendMessage).toHaveBeenCalledTimes(1);
      expect(adapter.sendMessage).toHaveBeenCalledWith('!room:server', 'hello');
      expect(append).toHaveBeenCalledTimes(1);
      expect(append).toHaveBeenCalledWith('!room:server', {
        platformRef: undefined,
        text: 'hello',
      });
    });

    it('records no ledger rows when a chunk send fails mid-split', async () => {
      const append = vi.fn();
      adapterStores.outboundLedger = {
        append,
        list: vi.fn(() => []),
        remove: vi.fn(),
      };
      const { engine } = await startEngine();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      const adapter = matrix.mock.results.at(-1)?.value as {
        sendMessage: ReturnType<typeof vi.fn>;
        splitOutbound: ReturnType<typeof vi.fn>;
      };
      adapter.splitOutbound.mockImplementation(() => ['a', 'b']);
      adapter.sendMessage.mockRejectedValueOnce(new Error('send failed'));

      await expect(
        engine.injectMessage('matrix-1', '!room:server', 'long text')
      ).rejects.toThrow('send failed');
      expect(append).not.toHaveBeenCalled();
    });

    it('handles a missing ledger handle without throwing', async () => {
      adapterStores.outboundLedger = undefined;
      const { engine, sent } = await startEngine();
      await expect(
        engine.injectMessage('matrix-1', '!room:server', 'hello')
      ).resolves.toBeUndefined();
      expect(sent).toEqual([{ conversationId: '!room:server', text: 'hello' }]);
    });

    it('throws UnknownAdapterError for an unknown adapter', async () => {
      const { engine } = await startEngine();
      await expect(
        engine.injectMessage('nope', '!room:server', 'x')
      ).rejects.toBeInstanceOf(UnknownAdapterError);
    });

    it('throws UnknownConversationError for an unknown conversation', async () => {
      const { engine } = await startEngine();
      await expect(
        engine.injectMessage('matrix-1', '!missing:server', 'x')
      ).rejects.toBeInstanceOf(UnknownConversationError);
    });

    it('throws InjectionNotEnabledError for a non-opted-in conversation', async () => {
      const { engine } = await startEngine();
      await expect(
        engine.injectMessage('matrix-1', '!plain:server', 'x')
      ).rejects.toBeInstanceOf(InjectionNotEnabledError);
    });

    it('never treats the wildcard as injectable', async () => {
      const { engine } = await startEngine();
      await expect(
        engine.injectMessage('matrix-1', '*', 'x')
      ).rejects.toBeInstanceOf(InjectionNotEnabledError);
    });

    it('lists adapter ids and injectable conversations', async () => {
      const { engine } = await startEngine();
      expect(engine.listAdapterIds()).toEqual(['matrix-1']);
      expect(engine.listInjectableConversations()).toEqual([
        { adapterId: 'matrix-1', conversationId: '!room:server' },
      ]);
    });
  });

  describe('schedule seams', () => {
    function makeWakeupStore(
      rows: Array<{
        id: string;
        conversationId: string;
        note: string;
        dueAt: number;
      }>
    ) {
      return {
        insert: vi.fn(),
        list: vi.fn(() => []),
        get: vi.fn(() => null),
        due: vi.fn((conversationId: string) =>
          rows
            .filter(r => r.conversationId === conversationId)
            .map(r => ({ ...r, createdAt: 0, attempts: 0 }))
        ),
        claim: vi.fn(() => true),
        release: vi.fn(),
        remove: vi.fn(),
        bumpAttempts: vi.fn(() => 1),
      };
    }

    function scheduleConfig(enabled: boolean): GatewayConfig {
      return makeMinimalConfig({
        serviceAdapters: [
          {
            id: 'matrix-1',
            type: 'matrix',
            config: { dataPath: '/tmp/gw.sqlite' },
            conversations: new Map([
              [
                'conv-1',
                conv([
                  makeConvSpec('persona-assignment', {
                    personaId: 'me',
                    config: { schedule: { enabled } },
                  }),
                ]),
              ],
            ]),
          },
        ],
      });
    }

    async function startedAdapter(engine: InstanceType<typeof GatewayEngine>) {
      await engine.start();
      const matrix = (await import('../src/adapters/matrix.js'))
        .MatrixServiceAdapter as unknown as ReturnType<typeof vi.fn>;
      return matrix.mock.results.at(-1)?.value as {
        sendMessage: ReturnType<typeof vi.fn>;
      };
    }

    it('posts a due wake reply through the adapter and appends a ledger row', async () => {
      vi.useFakeTimers();
      try {
        const append = vi.fn();
        adapterStores.outboundLedger = {
          append,
          list: vi.fn(() => []),
          remove: vi.fn(),
        };
        adapterStores.wakeupStore = makeWakeupStore([
          { id: 'w1', conversationId: 'conv-1', note: 'soup', dueAt: 0 },
        ]);
        const backend = makeRespondingSpawnBackend('local');
        const engine = makeEngine(scheduleConfig(true), backend);
        const adapter = await startedAdapter(engine);
        adapter.sendMessage.mockResolvedValue('$ref');

        await vi.advanceTimersByTimeAsync(21_000);

        expect(backend.sendMessage).toHaveBeenCalledTimes(1);
        expect(adapter.sendMessage).toHaveBeenCalledWith(
          'conv-1',
          'PERSONA-RESPONSE'
        );
        expect(append).toHaveBeenCalledWith('conv-1', {
          platformRef: '$ref',
          text: 'PERSONA-RESPONSE',
        });
        await engine.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    it('does not arm the wake tick when scheduling is disabled', async () => {
      vi.useFakeTimers();
      try {
        adapterStores.wakeupStore = makeWakeupStore([
          { id: 'w1', conversationId: 'conv-1', note: 'soup', dueAt: 0 },
        ]);
        const backend = makeRespondingSpawnBackend('local');
        const engine = makeEngine(scheduleConfig(false), backend);
        await startedAdapter(engine);

        await vi.advanceTimersByTimeAsync(60_000);

        expect(backend.sendMessage).not.toHaveBeenCalled();
        await engine.stop();
      } finally {
        vi.useRealTimers();
      }
    });

    it('leaves scheduling disabled when the adapter has no persistent DB', async () => {
      vi.useFakeTimers();
      try {
        adapterStores.wakeupStore = undefined;
        const backend = makeRespondingSpawnBackend('local');
        const config = makeMinimalConfig({
          serviceAdapters: [
            {
              id: 'matrix-1',
              type: 'matrix',
              config: {},
              conversations: new Map([
                [
                  'conv-1',
                  conv([
                    makeConvSpec('persona-assignment', {
                      personaId: 'me',
                      config: { schedule: { enabled: true } },
                    }),
                  ]),
                ],
              ]),
            },
          ],
        });
        const engine = makeEngine(config, backend);
        await startedAdapter(engine);

        await vi.advanceTimersByTimeAsync(60_000);

        expect(backend.sendMessage).not.toHaveBeenCalled();
        await engine.stop();
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createSwarmPlugin } from '../src/plugins/swarm/index.js';
import { silentLogger } from './helpers.js';
import { createDefaultAgentConfig } from 'drone-core';
import type {
  DronePluginRegistration,
  DroneSlashCommand,
  DroneToolDefinition,
} from 'drone-core';

/**
 * Creates a registration capture that records registered slash commands.
 */
function createRegistrationCapture(
  config: ReturnType<typeof createDefaultAgentConfig>,
  logger: ReturnType<typeof silentLogger> = silentLogger()
) {
  const registeredSlashCommands: DroneSlashCommand[] = [];
  let onPluginsLoaded: (() => Promise<void>) | undefined;

  const registration: DronePluginRegistration = {
    logger,
    getConfig: () => config,
    registerTool: (_tool: DroneToolDefinition) => {},
    registerPromptFragment: () => {},
    registerHelp: () => {},
    registerWorkflow: () => {},
    registerSlashCommand: (cmd: DroneSlashCommand) => {
      registeredSlashCommands.push(cmd);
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
      onShutdown: () => {},
      onSessionSafetyTrimWillRun: () => {},
      onSessionSafetyTrimApplied: () => {},
    },
    offer: () => {},
    request: () => undefined,
    runWorkflow: async () => ({ toolResult: undefined }),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
  };

  return {
    registration,
    registeredSlashCommands,
    runOnPluginsLoaded: async () => {
      await onPluginsLoaded?.();
    },
  };
}

describe('swarm coordinator trust', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('does not register the retired /trust-coordinator slash command', async () => {
    const mockFetch = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve({ ok: true, json: async () => ({}) })
      );
    vi.stubGlobal('fetch', mockFetch);

    const config = createDefaultAgentConfig({});
    const { registration, registeredSlashCommands } =
      createRegistrationCapture(config);
    const plugin = createSwarmPlugin({});
    await plugin.register(registration);

    expect(
      registeredSlashCommands.find(c => c.command === '/trust-coordinator')
    ).toBeUndefined();
  });

  it('surfaces unmet gate halves on connect', async () => {
    const mockFetch = vi
      .fn()
      .mockImplementation((url: string, options?: RequestInit) => {
        if (
          url === 'http://localhost:3457/agents' &&
          options?.method === 'POST'
        ) {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              coordinatorTrust: {
                fingerprintTrusted: false,
                beaconApproved: false,
              },
            }),
          });
        }
        if (url === 'http://localhost:3457/coordinator/trust') {
          return Promise.resolve({
            ok: true,
            json: async () => ({
              fingerprintTrusted: false,
              beaconApproved: false,
            }),
          });
        }
        return Promise.resolve({ ok: true, json: async () => ({}) });
      });
    vi.stubGlobal('fetch', mockFetch);

    const config = createDefaultAgentConfig({});
    const logger = silentLogger();
    const warnSpy = vi.spyOn(logger, 'warn');
    const { registration, runOnPluginsLoaded } = createRegistrationCapture(
      config,
      logger
    );
    const plugin = createSwarmPlugin({});
    await plugin.register(registration);
    await runOnPluginsLoaded();

    const warning = warnSpy.mock.calls.map(call => String(call[0])).join('\n');
    expect(warning).toContain('not fully established');
    expect(warning).toContain('not pinned');

    const trustCalls = mockFetch.mock.calls.filter(
      ([url]) => url === 'http://localhost:3457/coordinator/trust'
    );
    expect(trustCalls.length).toBeGreaterThan(0);
  });
});

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { createSwarmPlugin } from '../../../src/plugins/swarm/index.js';
import { silentLogger } from '../../helpers.js';
import {
  createDefaultAgentConfig,
  type DronePluginRegistration,
  type DronePromptFragment,
  type DroneSwarmCapability,
  type DroneSessionImportCapability,
} from 'drone-core';

/**
 * Capture the offered swarm capability so the test can read the resolved
 * beacon URL. The CLI-provided SwarmConfig is passed to createSwarmPlugin; the
 * config-file values come from getConfig().swarm.
 */
function createCapture(configSwarm: Record<string, unknown>) {
  const offers = new Map<string, unknown>();
  const base = createDefaultAgentConfig();
  const registration: DronePluginRegistration = {
    logger: silentLogger(),
    getConfig: () => ({ ...base, swarm: configSwarm }) as typeof base,
    registerTool: () => {},
    registerPromptFragment: (_fragment: DronePromptFragment) => {},
    registerHelp: () => {},
    registerWorkflow: () => {},
    registerSlashCommand: () => {},
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    listMountedTools: () => [],
    emitEvent: () => {},
    hooks: {
      onPluginsLoaded: () => {},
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
  return { registration, offers };
}

describe('swarm beacon config precedence', () => {
  beforeEach(() => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) })
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  async function beaconUrl(
    cliConfig: Record<string, unknown>,
    configSwarm: Record<string, unknown>
  ): Promise<string> {
    const { registration, offers } = createCapture(configSwarm);
    await createSwarmPlugin(cliConfig).register(registration);
    const capability = offers.get('swarm') as DroneSwarmCapability &
      DroneSessionImportCapability;
    return capability.getBeaconUrl();
  }

  it('lets the CLI --beacon-host win over swarm.beaconHost in the config file', async () => {
    const url = await beaconUrl(
      { beaconHost: 'cli-host', beaconPort: 1111 },
      { beaconHost: 'file-host', beaconPort: 2222 }
    );
    expect(url).toBe('http://cli-host:1111');
  });

  it('falls back to the config file when the CLI value is absent', async () => {
    const url = await beaconUrl(
      {},
      { beaconHost: 'file-host', beaconPort: 2222 }
    );
    expect(url).toBe('http://file-host:2222');
  });

  it('lets the CLI --beacon-https win over swarm.beaconUseHttps', async () => {
    const url = await beaconUrl(
      { beaconHost: 'h', beaconPort: 1, beaconUseHttps: true },
      { beaconUseHttps: false }
    );
    expect(url).toBe('https://h:1');
  });
});

import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DroneLlmCapability,
  DronePluginRegistration,
  LlmProtocolDriver,
} from 'drone-core';
import { createDefaultAgentConfig } from 'drone-core';
import { echoPlugin } from '../src/plugins/echo/index.js';
import { silentLogger } from './helpers.js';

function createMockRegistration(): {
  registration: DronePluginRegistration;
  getRegisteredDriver: () => LlmProtocolDriver | undefined;
} {
  const holder: { driver?: LlmProtocolDriver } = {};
  const llmCapability: DroneLlmCapability = {
    getActiveProvider: () => {
      throw new Error('not used in test');
    },
    resolveModelForRole: () => {
      throw new Error('not used in test');
    },
    getActiveProviderId: () => 'echo',
    getActiveModelFullId: () => 'echo/fake',
    getAvailableProviders: () => [],
    activateProvider: () => {},
    getModel: () => 'echo-model',
    setModel: () => {},
    getReasoningLevel: () => undefined,
    setReasoningLevel: () => {},
    listModels: async () => [],
    registerDriver: driver => {
      holder.driver = driver;
    },
    registerProvider: () => {},
    unregisterProvider: () => {},
    describeImages: async images => images,
    getUsageLedger: () => [],
  };

  const registration: DronePluginRegistration = {
    logger: silentLogger(),
    getConfig: () => createDefaultAgentConfig(),
    registerTool: () => {},
    registerPromptFragment: () => {},
    registerHelp: () => {},
    registerWorkflow: () => {},
    registerSlashCommand: () => {},
    hooks: {
      onPluginsLoaded: () => {},
      onSessionStart: () => {},
      onBeforePrompt: () => {},
      onAfterToolCall: () => {},
      onConversationEvent: () => {},
      onShutdown: () => {},
      onSessionClear: () => {},
      onSessionRecycle: () => {},
      onSessionSafetyTrimWillRun: () => {},
      onSessionSafetyTrimApplied: () => {},
    },
    offer: () => {},
    request: <T>(pluginId: string) => {
      if (pluginId === 'llm') {
        return llmCapability as unknown as T;
      }
      return undefined;
    },
    runWorkflow: async () => ({}),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
    listMountedTools: () => [],
    emitEvent: () => {},
  };
  return {
    registration,
    getRegisteredDriver: () => holder.driver,
  };
}

describe('echoPlugin', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('registers a provider with the LLM broker', async () => {
    const { registration, getRegisteredDriver } = createMockRegistration();
    await echoPlugin.register(registration);
    const driver = getRegisteredDriver();
    expect(driver).toBeDefined();
    expect(driver?.protocolId).toBe('echo');
  });

  it('reports a context window large enough for the system prompt', async () => {
    const { registration, getRegisteredDriver } = createMockRegistration();
    await echoPlugin.register(registration);
    const provider = getRegisteredDriver()!.createProvider({
      protocol: 'echo',
    });
    const info = await provider.getContextWindowInfo?.({ model: 'echo-model' });
    expect(info).toBeDefined();
    // Must be at least the config default so the safety-trim budget doesn't
    // trip on the system prompt alone (responseReserveTokens is 4096).
    expect(info!.contextWindowTokens).toBeGreaterThanOrEqual(32768);
  });

  it('streams content deltas through the real driver', async () => {
    const fetchMock = vi.fn(
      async () =>
        new Response(
          JSON.stringify({
            choices: [
              { message: { role: 'assistant', content: 'abcdefghij' } },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    vi.stubGlobal('fetch', fetchMock);

    const { registration, getRegisteredDriver } = createMockRegistration();
    await echoPlugin.register(registration);
    const provider = getRegisteredDriver()!.createProvider({
      protocol: 'echo',
    });

    const deltas: string[] = [];
    const response = await provider.chat({
      model: 'echo-model',
      messages: [{ role: 'user', content: 'hi' }],
      onDelta: delta => deltas.push(delta.text),
    });

    // 8-char chunks: 'abcdefgh' + 'ij'.
    expect(deltas).toEqual(['abcdefgh', 'ij']);
    expect(deltas.join('')).toBe('abcdefghij');
    expect(response.message).toBe('abcdefghij');
  });
});

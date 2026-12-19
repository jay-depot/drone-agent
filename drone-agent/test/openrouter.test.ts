import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  DroneConversationEvent,
  DroneLlmCapability,
  DronePluginRegistration,
  DroneSessionSafetyTrimPayload,
} from 'drone-core';
import { createDefaultAgentConfig } from 'drone-core';
import { openrouterPlugin } from '../src/plugins/openrouter/index.js';
import { silentLogger } from './helpers.js';

type HookBucket = {
  onPluginsLoaded: Array<() => Promise<void>>;
  onSessionStart: Array<() => Promise<void>>;
  onBeforePrompt: Array<() => Promise<void>>;
  onAfterToolCall: Array<() => Promise<void>>;
  onConversationEvent: Array<(event: DroneConversationEvent) => Promise<void>>;
  onSessionClear: Array<() => Promise<void>>;
  onSessionRecycle: Array<() => Promise<void>>;
  onShutdown: Array<() => Promise<void>>;
  onSessionSafetyTrimWillRun: Array<
    (payload: DroneSessionSafetyTrimPayload) => Promise<void>
  >;
  onSessionSafetyTrimApplied: Array<
    (payload: DroneSessionSafetyTrimPayload) => Promise<void>
  >;
};

function createRegistrationCapture() {
  const config = createDefaultAgentConfig();
  const hooks: HookBucket = {
    onPluginsLoaded: [],
    onSessionStart: [],
    onBeforePrompt: [],
    onAfterToolCall: [],
    onConversationEvent: [],
    onSessionClear: [],
    onSessionRecycle: [],
    onShutdown: [],
    onSessionSafetyTrimWillRun: [],
    onSessionSafetyTrimApplied: [],
  };

  let registeredDriver: import('drone-core').LlmProtocolDriver | undefined;
  const llmCap: DroneLlmCapability = {
    registerDriver: driver => {
      registeredDriver = driver;
    },
    registerProvider: () => {},
    unregisterProvider: () => {},
    getActiveProvider: () => ({
      chat: async () => ({ message: 'ok' }),
      getContextWindowInfo: async () => null,
    }),
    resolveModelForRole: () => ({
      provider: { chat: async () => ({ message: 'ok' }) },
      providerId: 'openrouter',
      model: 'openai/gpt-4o',
    }),
    getActiveProviderId: () => 'openrouter',
    getActiveModelFullId: () => 'openrouter/fake',
    getAvailableProviders: () => [{ id: 'openrouter', precedence: 1000 }],
    activateProvider: () => {},
    getModel: () => 'openai/gpt-4o',
    setModel: () => {},
    getReasoningLevel: () => undefined,
    setReasoningLevel: (_level: unknown) => {},
    listModels: async () => {
      return [];
    },
    describeImages: async images => images,
    getUsageLedger: () => [],
  };

  const registration: DronePluginRegistration = {
    logger: silentLogger(),
    getConfig: () => config,
    registerTool: () => {},
    registerPromptFragment: () => {},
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
      onPluginsLoaded: cb => hooks.onPluginsLoaded.push(cb),
      onSessionStart: cb => hooks.onSessionStart.push(cb),
      onBeforePrompt: cb => hooks.onBeforePrompt.push(cb),
      onAfterToolCall: cb => hooks.onAfterToolCall.push(cb),
      onConversationEvent: cb => hooks.onConversationEvent.push(cb),
      onSessionClear: cb => hooks.onSessionClear.push(cb),
      onSessionRecycle: () => {},
      onShutdown: cb => hooks.onShutdown.push(cb),
      onSessionSafetyTrimWillRun: cb =>
        hooks.onSessionSafetyTrimWillRun.push(cb),
      onSessionSafetyTrimApplied: cb =>
        hooks.onSessionSafetyTrimApplied.push(cb),
    },
    offer: () => {},
    request: <T>(id: string) =>
      (id === 'llm' ? (llmCap as T) : undefined) as T | undefined,
    runWorkflow: async () => ({ toolResult: '{}' }),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
  };

  return {
    config,
    registration,
    getRegisteredDriver: () => registeredDriver,
    getProviderViaDriver: () => {
      const driver = registeredDriver;
      if (!driver) throw new Error('driver not registered');
      return driver.createProvider({
        protocol: 'openrouter',
        baseUrl: config.openrouter.baseUrl,
        apiKey: config.openrouter.apiKey,
      });
    },
  };
}

describe('openrouter plugin', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('retries once with provider hints on tool-routing 404', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';

    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: {
              message:
                'No endpoints found that support tool use. Try disabling "notepad__notepad__set".',
              code: 404,
            },
          }),
          { status: 404, headers: { 'content-type': 'application/json' } }
        )
      )
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            id: 'chatcmpl_1',
            choices: [
              {
                finish_reason: 'tool_calls',
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_abc123',
                      type: 'function',
                      function: {
                        name: 'file__read',
                        arguments: '{"path":"README.md"}',
                      },
                    },
                  ],
                },
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
      );

    vi.stubGlobal('fetch', fetchMock);

    await openrouterPlugin.register(capture.registration);
    const provider = capture.getProviderViaDriver();

    const response = await provider.chat({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'Read file' }],
      tools: [
        {
          name: 'file__read',
          description: 'Read file',
          inputSchema: {
            type: 'object',
            properties: {
              path: { type: 'string' },
            },
            required: ['path'],
            additionalProperties: false,
          },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);

    const firstInit = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const firstBody = JSON.parse(firstInit.body as string) as {
      provider?: Record<string, unknown>;
      tools?: unknown[];
    };
    expect(firstBody.tools?.length).toBe(1);
    expect(firstBody.provider).toBeUndefined();

    const secondInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    const secondBody = JSON.parse(secondInit.body as string) as {
      provider?: { require_parameters?: boolean };
      tools?: unknown[];
    };
    expect(secondBody.tools?.length).toBe(1);
    expect(secondBody.provider?.require_parameters).toBe(true);

    expect(response.toolCalls).toEqual([
      {
        id: 'call_abc123',
        name: 'file__read',
        arguments: { path: 'README.md' },
      },
    ]);
  });

  it('does not retry for non-routing errors', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: 'rate limit exceeded',
            code: 429,
          },
        }),
        { status: 429, headers: { 'content-type': 'application/json' } }
      )
    );

    vi.stubGlobal('fetch', fetchMock);

    await openrouterPlugin.register(capture.registration);
    const provider = capture.getProviderViaDriver();

    await expect(
      provider.chat({
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Hello' }],
        tools: [
          {
            name: 'file__read',
            description: 'Read file',
            inputSchema: {
              type: 'object',
              properties: {
                path: { type: 'string' },
              },
              required: ['path'],
            },
          },
        ],
      })
    ).rejects.toThrow('rate limit exceeded');

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('surfaces the real error body when the tool-routing sniff declines', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          error: {
            message: 'This model requires more context: prompt exceeds limit',
            code: 400,
          },
        }),
        { status: 400, headers: { 'content-type': 'application/json' } }
      )
    );

    vi.stubGlobal('fetch', fetchMock);

    await openrouterPlugin.register(capture.registration);
    const provider = capture.getProviderViaDriver();

    const error = await provider
      .chat({
        model: 'openai/gpt-4o',
        messages: [{ role: 'user', content: 'Hello' }],
      })
      .catch((e: unknown) => e as Error);

    expect(error).toBeInstanceOf(Error);
    expect(error.message).toContain('prompt exceeds limit');
    expect(error.message).not.toContain('(could not read response body)');
    expect((error as { body?: string }).body).toContain('prompt exceeds limit');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('passes canonical mcp tool names through unchanged', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'chatcmpl_2',
          choices: [
            {
              finish_reason: 'tool_calls',
              message: {
                role: 'assistant',
                content: '',
                tool_calls: [
                  {
                    id: 'call_mcp_1',
                    type: 'function',
                    function: {
                      name: 'mcp__github__list_resources',
                      arguments: '{}',
                    },
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    vi.stubGlobal('fetch', fetchMock);

    await openrouterPlugin.register(capture.registration);
    const provider = capture.getProviderViaDriver();

    const response = await provider.chat({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'List MCP resources' }],
      tools: [
        {
          name: 'mcp__github__list_resources',
          description: 'List resources',
          inputSchema: {
            type: 'object',
            properties: {},
          },
        },
      ],
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const body = JSON.parse(init.body as string) as {
      tools: Array<{ function: { name: string } }>;
    };
    expect(body.tools[0]?.function.name).toBe('mcp__github__list_resources');

    expect(response.toolCalls).toEqual([
      {
        id: 'call_mcp_1',
        name: 'mcp__github__list_resources',
        arguments: {},
      },
    ]);
  });

  it('extracts reasoning from message.reasoning when choice.reasoning is absent', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'chatcmpl_10',
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: 'Final answer',
                reasoning: 'Deep reasoning chain here',
              },
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    await openrouterPlugin.register(capture.registration);
    const provider = capture.getProviderViaDriver();

    const response = await provider.chat({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'think step by step' }],
    });

    expect(response.reasoning).toBe('Deep reasoning chain here');
    expect(response.message).toBe('Final answer');
  });

  it('prefers choice.reasoning over message.reasoning when both are present', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';

    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          id: 'chatcmpl_11',
          choices: [
            {
              finish_reason: 'stop',
              message: {
                role: 'assistant',
                content: 'Final answer',
                reasoning: 'Message-level reasoning',
              },
              reasoning: 'Choice-level reasoning',
            },
          ],
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);

    await openrouterPlugin.register(capture.registration);
    const provider = capture.getProviderViaDriver();

    const response = await provider.chat({
      model: 'openai/gpt-4o',
      messages: [{ role: 'user', content: 'think step by step' }],
    });

    expect(response.reasoning).toBe('Choice-level reasoning');
    expect(response.message).toBe('Final answer');
  });
});

describe('openrouter usage', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function stubChatFetch(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'or_usage',
          choices: [
            {
              finish_reason: 'stop',
              message: { role: 'assistant', content: 'hey' },
            },
          ],
          usage: {
            prompt_tokens: 200,
            completion_tokens: 30,
            total_tokens: 230,
            cost: 0.011,
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  it('maps OpenRouter usage.cost onto the response', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';
    stubChatFetch();

    await openrouterPlugin.register(capture.registration);
    const provider = capture.getProviderViaDriver();
    const response = await provider.chat({
      model: 'test/model',
      messages: [{ role: 'user', content: 'hi' }],
    });

    expect(response.usage).toEqual({
      promptTokens: 200,
      completionTokens: 30,
      totalTokens: 230,
      cost: 0.011,
    });
  });

  it('sends usage.include only when sendUsageInclude is configured', async () => {
    const capture = createRegistrationCapture();
    capture.config.openrouter.apiKey = 'test-openrouter-key';
    capture.config.openrouter.baseUrl = 'https://openrouter.ai/api/v1';
    await openrouterPlugin.register(capture.registration);
    const driver = capture.getRegisteredDriver();
    if (!driver) throw new Error('driver not registered');

    const withValve = driver.createProvider({
      protocol: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'test-openrouter-key',
      sendUsageInclude: true,
    });
    const withoutValve = driver.createProvider({
      protocol: 'openrouter',
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'test-openrouter-key',
    });

    const fetchMock = stubChatFetch();

    await withValve.chat({
      model: 'test/model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(JSON.parse(init.body as string).usage).toEqual({ include: true });

    await withoutValve.chat({
      model: 'test/model',
      messages: [{ role: 'user', content: 'hi' }],
    });
    const secondInit = fetchMock.mock.calls[1]?.[1] as RequestInit;
    expect(JSON.parse(secondInit.body as string).usage).toBeUndefined();
  });
});

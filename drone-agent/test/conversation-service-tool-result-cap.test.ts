import { describe, expect, it, vi } from 'vitest';
import type { DronePluginEngine } from '../src/runtime/plugin-engine.js';
import {
  createDefaultAgentConfig,
  type DroneChatResponse,
  type DroneContextWindowInfo,
  type DroneLlmCapability,
  type DroneLlmProvider,
} from 'drone-core';
import { createConversationService } from '../src/runtime/conversation-service.js';
import { createContextBudgetService } from '../src/runtime/context-budget-service.js';
import type { ContextBudgetService } from '../src/runtime/context-budget-service.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { createMockEngine, silentLogger } from './helpers.js';

/**
 * A moderate window so the percentage caps bite at test scale:
 *   per-result 15% -> 3000 tokens (12000 chars)
 *   per-batch 30% -> 6000 tokens (24000 chars)
 * The window is large enough that the base session stays inside the safety
 * budget (the default responseReserveTokens is 4096).
 */
const WINDOW = 20_000;
const RESULT_TOO_BIG = 'x'.repeat(40_000);

function makeProvider(
  chatResponses: DroneChatResponse[],
  contextWindowTokens = WINDOW
): DroneLlmProvider {
  const chatMock = vi.fn(async () => {
    if (chatResponses.length === 0) {
      return { message: 'no more responses queued' };
    }
    return chatResponses.shift() as DroneChatResponse;
  });
  return {
    chat: chatMock,
    getContextWindowInfo: async () =>
      ({
        model: 'fake',
        contextWindowTokens,
        source: 'config',
      }) satisfies DroneContextWindowInfo,
  };
}

function makeBudgetService(provider: DroneLlmProvider): ContextBudgetService {
  return createContextBudgetService({
    config: createDefaultAgentConfig(),
    renderPromptFragments: async () => [],
    getProvider: () => provider,
    getModel: () => 'fake',
  });
}

function makeLlmCapability(provider: DroneLlmProvider): DroneLlmCapability {
  return {
    getActiveProvider: () => provider,
    resolveModelForRole: () => ({
      provider,
      providerId: 'test-provider',
      model: 'fake',
    }),
    getActiveProviderId: () => 'test-provider',
    getActiveModelFullId: () => 'test-provider/fake',
    getAvailableProviders: () => [{ id: 'test-provider', precedence: 1000 }],
    activateProvider: () => {},
    getModel: () => 'fake',
    setModel: () => {},
    getReasoningLevel: () => undefined,
    setReasoningLevel: (_level: unknown) => {},
    listModels: async () => ['fake'],
    registerDriver: () => {},
    registerProvider: () => {},
    unregisterProvider: () => {},
    describeImages: async images => images,
    getUsageLedger: () => [],
  };
}

type SetupOptions = {
  toolCalls: Array<{
    id: string;
    name: string;
    arguments: Record<string, unknown>;
  }>;
  executeToolImpl: (name: string) => Promise<string>;
  config?: ReturnType<typeof createDefaultAgentConfig>;
};

function setup(options: SetupOptions): {
  conversation: ReturnType<typeof createConversationService>;
  sessionManager: ReturnType<typeof createSessionManager>;
} {
  const engine = createMockEngine({
    tools: [
      {
        name: 'big_tool',
        description: 'returns a large result',
        inputSchema: { type: 'object', properties: {} },
      },
    ],
    executeToolImpl: async (name: string) => options.executeToolImpl(name),
  });
  const provider = makeProvider([
    { toolCalls: options.toolCalls },
    { message: 'done' },
  ]);
  const config = options.config ?? createDefaultAgentConfig();
  const sessionManager = createSessionManager();
  const budgetService = makeBudgetService(provider);
  const conversation = createConversationService({
    engine: engine as unknown as DronePluginEngine,
    config,
    logger: silentLogger(),
    sessionManager,
    budgetService,
  });
  (engine as { getCapability: (id: string) => unknown }).getCapability = (
    id: string
  ) => (id === 'llm' ? makeLlmCapability(provider) : undefined);
  return { conversation, sessionManager };
}

describe('conversation service — tool-result size guard', () => {
  it('caps the content carried by the per-call toolResult event', async () => {
    const config = createDefaultAgentConfig();
    config.session.maxToolBatchTokensPercent = 0;
    const { conversation } = setup({
      toolCalls: [{ id: '1', name: 'big_tool', arguments: {} }],
      executeToolImpl: async () => RESULT_TOO_BIG,
      config,
    });

    let toolResultContent = '';
    await conversation.sendUserMessage('go', evt => {
      if (evt.kind === 'toolResult') toolResultContent = evt.content;
    });

    expect(toolResultContent).toContain('[Output truncated at ~3000 tokens');
    expect(toolResultContent.length).toBeLessThan(RESULT_TOO_BIG.length);
  });

  it('caps an error result too (H4: the guard is unconditional)', async () => {
    const config = createDefaultAgentConfig();
    config.session.maxToolBatchTokensPercent = 0;
    const { conversation } = setup({
      toolCalls: [{ id: '1', name: 'big_tool', arguments: {} }],
      executeToolImpl: async () => {
        throw new Error('y'.repeat(40_000));
      },
      config,
    });

    let toolResultContent = '';
    await conversation.sendUserMessage('go', evt => {
      if (evt.kind === 'toolResult') toolResultContent = evt.content;
    });

    expect(toolResultContent).toContain('[Output truncated at ~3000 tokens');
  });

  it('applies the per-batch budget at the session seam and emits a notice', async () => {
    const config = createDefaultAgentConfig();
    config.session.maxToolResultTokensPercent = 0;
    const { conversation, sessionManager } = setup({
      toolCalls: [
        { id: '1', name: 'big_tool', arguments: { n: 1 } },
        { id: '2', name: 'big_tool', arguments: { n: 2 } },
      ],
      executeToolImpl: async () => 'z'.repeat(40_000),
      config,
    });

    const notices: string[] = [];
    await conversation.sendUserMessage('go', evt => {
      if (evt.kind === 'notice') notices.push(evt.content);
    });

    expect(notices.some(n => n.includes('Per-batch tool-result budget'))).toBe(
      true
    );

    const toolMessages = sessionManager
      .getTurns()
      .flatMap(turn => turn.messages)
      .filter(message => message.role === 'tool');
    expect(toolMessages).toHaveLength(2);
    // The first result is capped to the batch budget; the second is omitted.
    expect(toolMessages[0].content).toContain('[Output truncated');
    expect(toolMessages[1].content).toContain('[Result omitted');
  });
});

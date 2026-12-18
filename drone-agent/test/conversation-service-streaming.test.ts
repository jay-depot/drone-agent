import { describe, expect, it, vi } from 'vitest';
import type { DronePluginEngine } from '../src/runtime/plugin-engine.js';
import {
  createDefaultAgentConfig,
  type DroneChatResponse,
  type DroneContextWindowInfo,
  type DroneLlmCapability,
  type DroneLlmProvider,
  type DroneStreamDelta,
} from 'drone-core';
import {
  createConversationService,
  CANCEL_SENTINEL,
} from '../src/runtime/conversation-service.js';
import { createContextBudgetService } from '../src/runtime/context-budget-service.js';
import type { ContextBudgetService } from '../src/runtime/context-budget-service.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { createMockEngine, silentLogger } from './helpers.js';

/**
 * A provider whose chat() emits deltas through the request's onDelta sink and
 * then returns a whole response. Mirrors a streaming driver.
 */
function makeStreamingProvider(
  script: (
    onDelta: (delta: DroneStreamDelta) => void
  ) => DroneChatResponse | Promise<DroneChatResponse>
): DroneLlmProvider {
  return {
    chat: async request => {
      const onDelta = request.onDelta ?? (() => {});
      return script(onDelta);
    },
    getContextWindowInfo: async () =>
      ({
        model: 'fake',
        contextWindowTokens: 1_000_000,
        source: 'config',
      }) satisfies DroneContextWindowInfo,
  };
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

function makeBudgetService(provider: DroneLlmProvider): ContextBudgetService {
  return createContextBudgetService({
    config: createDefaultAgentConfig(),
    renderPromptFragments: async () => [],
    getProvider: () => provider,
    getModel: () => 'fake',
  });
}

function wire(
  provider: DroneLlmProvider,
  config = createDefaultAgentConfig()
): {
  conversation: ReturnType<typeof createConversationService>;
  engine: ReturnType<typeof createMockEngine>;
} {
  const engine = createMockEngine({
    tools: [],
    executeToolImpl: async () => 'ok',
  });
  (engine as { getCapability: (id: string) => unknown }).getCapability = (
    id: string
  ) => (id === 'llm' ? makeLlmCapability(provider) : undefined);
  const conversation = createConversationService({
    engine: engine as unknown as DronePluginEngine,
    config,
    logger: silentLogger(),
    sessionManager: createSessionManager(),
    budgetService: makeBudgetService(provider),
  });
  return { conversation, engine };
}

describe('conversation service — token streaming', () => {
  it('emits delta events before the whole events in order', async () => {
    const provider = makeStreamingProvider(onDelta => {
      onDelta({ channel: 'reasoning', text: 'think ' });
      onDelta({ channel: 'reasoning', text: 'more' });
      onDelta({ channel: 'content', text: 'Hello ' });
      onDelta({ channel: 'content', text: 'world' });
      return { message: 'Hello world', reasoning: 'think more' };
    });
    const { conversation } = wire(provider);

    const kinds: string[] = [];
    const reply = await conversation.sendUserMessage('hi', evt => {
      kinds.push(evt.kind);
    });

    expect(reply).toBe('Hello world');
    expect(kinds).toEqual([
      'reasoningDelta',
      'reasoningDelta',
      'assistantMessageDelta',
      'assistantMessageDelta',
      'reasoning',
      'reasoningComplete',
      'assistantMessage',
      'assistantMessageComplete',
    ]);
  });

  it('emits streamReset and no whole event for a degenerate response', async () => {
    const provider = makeStreamingProvider(onDelta => {
      onDelta({ channel: 'content', text: 'partial' });
      return { message: '' };
    });
    const { conversation } = wire(provider);

    const events: string[] = [];
    await conversation.sendUserMessage('hi', evt => {
      events.push(evt.kind);
    });

    expect(events).toContain('assistantMessageDelta');
    expect(events).toContain('streamReset');
    expect(events).not.toContain('assistantMessage');
  });

  it('emits streamReset and returns CANCEL_SENTINEL when cancelled after deltas', async () => {
    const provider: DroneLlmProvider = {
      chat: async request => {
        request.onDelta?.({ channel: 'content', text: 'partial' });
        // Cancel mid-flight the way the real host does; cancelCurrentRequest
        // aborts the turn signal, which a real driver observes by throwing.
        conversation.cancelCurrentRequest();
        throw new Error('aborted');
      },
      getContextWindowInfo: async () =>
        ({
          model: 'fake',
          contextWindowTokens: 1_000_000,
          source: 'config',
        }) satisfies DroneContextWindowInfo,
    };
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => 'ok',
    });
    (engine as { getCapability: (id: string) => unknown }).getCapability = (
      id: string
    ) => (id === 'llm' ? makeLlmCapability(provider) : undefined);
    const conversation = createConversationService({
      engine: engine as unknown as DronePluginEngine,
      config: createDefaultAgentConfig(),
      logger: silentLogger(),
      sessionManager: createSessionManager(),
      budgetService: makeBudgetService(provider),
    });

    const events: string[] = [];
    const reply = await conversation.sendUserMessage('hi', evt => {
      events.push(evt.kind);
    });

    expect(reply).toBe(CANCEL_SENTINEL);
    expect(events).toContain('streamReset');
    expect(events).not.toContain('assistantMessage');
  });

  it('does not call onDelta when llm.streaming is false', async () => {
    const chatMock = vi.fn(async (_request: { onDelta?: unknown }) => {
      return { message: 'buffered reply' };
    });
    const provider: DroneLlmProvider = {
      chat: chatMock,
      getContextWindowInfo: async () =>
        ({
          model: 'fake',
          contextWindowTokens: 1_000_000,
          source: 'config',
        }) satisfies DroneContextWindowInfo,
    };
    const config = createDefaultAgentConfig();
    config.llm.streaming = false;
    const { conversation } = wire(provider, config);

    const kinds: string[] = [];
    await conversation.sendUserMessage('hi', evt => {
      kinds.push(evt.kind);
    });

    expect(chatMock).toHaveBeenCalledTimes(1);
    expect(chatMock.mock.calls[0][0].onDelta).toBeUndefined();
    expect(kinds).toEqual(['assistantMessage', 'assistantMessageComplete']);
  });
});

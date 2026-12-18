import { describe, expect, it, vi } from 'vitest';
import type { DronePluginEngine } from '../src/runtime/plugin-engine.js';
import {
  createDefaultAgentConfig,
  type DroneContextWindowInfo,
  type DroneImageContent,
  type DroneLlmCapability,
  type DroneLlmProvider,
  type DroneReasoningLevel,
} from 'drone-core';
import { createConversationService } from '../src/runtime/conversation-service.js';
import { createContextBudgetService } from '../src/runtime/context-budget-service.js';
import type { ContextBudgetService } from '../src/runtime/context-budget-service.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { createMockEngine, silentLogger } from './helpers.js';

function makeProvider(): DroneLlmProvider {
  const chatMock = vi.fn(async () => ({ message: 'done' }));
  return {
    chat: chatMock,
    getContextWindowInfo: async () =>
      ({
        model: 'fake',
        contextWindowTokens: 1_000_000,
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
    setReasoningLevel: (_level: DroneReasoningLevel | undefined) => {},
    listModels: async () => ['fake'],
    registerDriver: () => {},
    registerProvider: () => {},
    unregisterProvider: () => {},
    hasVision: () => true,
    describeImages: async images => images,
    getUsageLedger: () => [],
  };
}

type Harness = {
  conversation: ReturnType<typeof createConversationService>;
  sessionManager: ReturnType<typeof createSessionManager>;
};

function setup(options: { maxImagesPerMessage?: number }): Harness {
  const engine = createMockEngine({
    tools: [],
    executeToolImpl: async () => 'unused',
  });
  const provider = makeProvider();
  const llm = makeLlmCapability(provider);
  const config = createDefaultAgentConfig();
  config.log.enabled = false;
  if (options.maxImagesPerMessage !== undefined) {
    config.session.maxImagesPerMessage = options.maxImagesPerMessage;
  }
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
  ) => {
    if (id === 'llm') return llm;
    return undefined;
  };
  return { conversation, sessionManager };
}

function img(n: number): DroneImageContent {
  return { mimeType: 'image/png', data: `data-${n}` };
}

/** The user turn appended to the session for the last send. */
function lastUserTurn(sessionManager: ReturnType<typeof createSessionManager>) {
  const users = sessionManager.getMessages().filter(m => m.role === 'user');
  return users[users.length - 1];
}

describe('conversation-service sendUserMessage images', () => {
  it('appends caller-supplied images to the user turn', async () => {
    const h = setup({});
    const images = [img(1), img(2)];

    await h.conversation.sendUserMessage('look', undefined, images);

    expect(lastUserTurn(h.sessionManager).images).toEqual(images);
  });

  it('appends no images when none are supplied', async () => {
    const h = setup({});

    await h.conversation.sendUserMessage('hello');

    expect(lastUserTurn(h.sessionManager).images).toBeUndefined();
  });

  it('caps caller-supplied images at maxImagesPerMessage and adds the marker', async () => {
    const h = setup({ maxImagesPerMessage: 2 });

    await h.conversation.sendUserMessage('look', undefined, [
      img(1),
      img(2),
      img(3),
    ]);

    const turn = lastUserTurn(h.sessionManager);
    expect(turn.images?.map(i => i.data)).toEqual(['data-1', 'data-2']);
    expect(turn.content).toContain('1 additional images omitted');
  });
});

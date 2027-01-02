/**
 * Behaviour tests for the missed-slash one-shot reminder (ADR 335 D5/D6/D7).
 *
 * The reminder is queued at the text-append funnel in `sendUserMessage`,
 * gated by the first-token-is-a-command-name rule and the
 * `session.announceSlashCommandHints` config key, and suppressed per-turn by
 * `options.skipCommandHint`.
 */

import { describe, expect, it, vi } from 'vitest';
import type { DronePluginEngine } from '../src/runtime/plugin-engine.js';
import type { DroneSlashCommand } from 'drone-core';
import {
  createDefaultAgentConfig,
  type DroneChatResponse,
  type DroneContextWindowInfo,
  type DroneLlmCapability,
  type DroneLlmProvider,
} from 'drone-core';
import { createConversationService } from '../src/runtime/conversation-service.js';
import { createContextBudgetService } from '../src/runtime/context-budget-service.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { createMockEngine, silentLogger } from './helpers.js';

function makeProvider(
  chatResponses: DroneChatResponse[]
): DroneLlmProvider & { __chatMock: ReturnType<typeof vi.fn> } {
  const chatMock = vi.fn(async () => {
    if (chatResponses.length === 0) {
      return { message: 'no more responses queued' };
    }
    return chatResponses.shift() as DroneChatResponse;
  });
  return {
    chat: chatMock as unknown as DroneLlmProvider['chat'],
    getContextWindowInfo: async () =>
      ({
        model: 'fake',
        contextWindowTokens: 1_000_000,
        source: 'config',
      }) satisfies DroneContextWindowInfo,
    __chatMock: chatMock,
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

const COMMANDS: DroneSlashCommand[] = [
  {
    command: '/help',
    description: 'Show this help',
    handler: async () => true,
  },
  {
    command: '/checkpoint',
    description: 'Checkpoints',
    subcommands: ['create', 'restore', 'delete', 'rename', 'list'],
    handler: async () => true,
  },
];

function makeConversation(
  provider: DroneLlmProvider,
  configure?: (config: ReturnType<typeof createDefaultAgentConfig>) => void
) {
  const engine = createMockEngine({
    tools: [],
    executeToolImpl: async () => 'ok',
  });
  engine.getSlashCommands = () => COMMANDS;
  // Record every queue call: the queue is drained during the request build,
  // so asserting on drain results after the turn would always be empty.
  const queued: string[] = [];
  const originalQueue = engine.queueSystemReminder;
  engine.queueSystemReminder = (content: string) => {
    queued.push(content);
    originalQueue(content);
  };
  const config = createDefaultAgentConfig();
  configure?.(config);
  const budgetService = createContextBudgetService({
    config,
    renderPromptFragments: async () => [],
    getProvider: () => provider,
    getModel: () => 'fake',
  });
  const conversation = createConversationService({
    engine: engine as unknown as DronePluginEngine,
    config,
    logger: silentLogger(),
    sessionManager: createSessionManager(),
    budgetService,
  });
  (engine as { getCapability: (id: string) => unknown }).getCapability = (
    id: string
  ) => (id === 'llm' ? makeLlmCapability(provider) : undefined);
  return { conversation, engine, queued };
}

/** The trailing <system-reminder> user message of the first chat request. */
function trailingReminderOf(
  provider: ReturnType<typeof makeProvider>
): string | undefined {
  const request = provider.__chatMock.mock.calls[0]?.[0] as {
    messages: Array<{ role: string; content: string }>;
  };
  return request.messages
    .filter(m => m.role === 'user' && m.content.includes('<system-reminder>'))
    .map(m => m.content)
    .at(-1);
}

describe('missed-slash reminder', () => {
  it('queues exactly one reminder for a prose turn that starts with a command name', async () => {
    const provider = makeProvider([{ message: 'reply' }]);
    const { conversation, queued } = makeConversation(provider);

    await conversation.sendUserMessage('help me understand');

    expect(queued).toHaveLength(1);
    expect(queued[0]).toContain('# Possible missed slash command');
    expect(queued[0]).toContain('starts with the word "help"');
  });

  it('drains the reminder into the trailing user <system-reminder> of the same request', async () => {
    const provider = makeProvider([{ message: 'reply' }]);
    const { conversation } = makeConversation(provider);

    await conversation.sendUserMessage('checkpoint create foo');

    const trailing = trailingReminderOf(provider);
    expect(trailing).toBeDefined();
    expect(trailing).toContain('<system-reminder>');
    expect(trailing).toContain('# Possible missed slash command');
    expect(trailing).toContain('"checkpoint" is a slash command');
  });

  it('does NOT queue a reminder when skipCommandHint is set', async () => {
    const provider = makeProvider([{ message: 'reply' }]);
    const { conversation, queued } = makeConversation(provider);

    await conversation.sendUserMessage(
      'help me understand',
      undefined,
      undefined,
      { skipCommandHint: true }
    );

    expect(queued).toHaveLength(0);
  });

  it('does NOT queue a reminder when announceSlashCommandHints is false', async () => {
    const provider = makeProvider([{ message: 'reply' }]);
    const { conversation, queued } = makeConversation(provider, config => {
      config.session.announceSlashCommandHints = false;
    });

    await conversation.sendUserMessage('help me understand');

    expect(queued).toHaveLength(0);
  });

  it('does NOT queue a reminder for ordinary prose', async () => {
    const provider = makeProvider([{ message: 'reply' }]);
    const { conversation, queued } = makeConversation(provider);

    await conversation.sendUserMessage('good morning, how are you?');

    expect(queued).toHaveLength(0);
  });
});

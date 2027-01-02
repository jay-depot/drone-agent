import { describe, expect, it, vi } from 'vitest';
import type { DronePluginEngine } from '../src/runtime/plugin-engine.js';
import {
  createDefaultAgentConfig,
  type DroneChatResponse,
  type DroneContextWindowInfo,
  type DroneConversationEvent,
  type DroneLlmCapability,
  type DroneLlmProvider,
  type DroneGuardrailConfig,
  type DroneReasoningLevel,
} from 'drone-core';
import { createConversationService } from '../src/runtime/conversation-service.js';
import { createContextBudgetService } from '../src/runtime/context-budget-service.js';
import type { ContextBudgetService } from '../src/runtime/context-budget-service.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { createMockEngine, silentLogger } from './helpers.js';

// ---------------------------------------------------------------------------
// Test fixtures
// ---------------------------------------------------------------------------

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
    chat: chatMock,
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
    setReasoningLevel: (_level: DroneReasoningLevel | undefined) => {},
    listModels: async () => ['fake'],
    registerDriver: () => {},
    registerProvider: () => {},
    unregisterProvider: () => {},
    describeImages: async images => images,
    getUsageLedger: () => [],
  };
}

function makeBudgetService(
  provider: DroneLlmProvider,
  promptFragments?: string[]
): ContextBudgetService {
  return createContextBudgetService({
    config: createDefaultAgentConfig(),
    renderPromptFragments: async () => promptFragments ?? [],
    getProvider: () => provider,
    getModel: () => 'fake',
  });
}

function makeBudgetServiceWithFooter(
  provider: DroneLlmProvider
): ContextBudgetService {
  return createContextBudgetService({
    config: createDefaultAgentConfig(),
    renderPromptFragments: async () => [],
    renderPromptFragmentsByPhase: async phase =>
      phase === 'header' ? ['header-fragment'] : ['footer-fragment'],
    getProvider: () => provider,
    getModel: () => 'fake',
  });
}

function findEnvelopeRequest(
  provider: DroneLlmProvider & { __chatMock: ReturnType<typeof vi.fn> },
  needle: string
): Array<{ role: string; content: string }> {
  for (const call of provider.__chatMock.mock.calls) {
    const request = call[0] as {
      messages: Array<{ role: string; content: string }>;
    };
    const last = request.messages[request.messages.length - 1];
    if (last?.role === 'user' && last.content.includes(needle)) {
      return request.messages;
    }
  }
  throw new Error(`no captured request carried the envelope text: ${needle}`);
}

const defaultGuardrail: DroneGuardrailConfig = {
  brokenResponses: { hintAfter: 2, maxHints: 2 },
  reasoningOnlyResponses: { hintAfter: 4, maxHints: 2 },
  identicalToolCalls: { hintAfter: 2, maxHints: 3 },
};

// ---------------------------------------------------------------------------
// Feature 1: Broken response detection & retry
// ---------------------------------------------------------------------------

describe('createConversationService — broken response guardrails', () => {
  it('retries truly-empty responses up to hintAfter before injecting hints', async () => {
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => '',
    });
    const provider = makeProvider([
      // First two: empty responses (phase 1, no hint)
      { message: '' },
      { message: '' },
      // Next two: empty with hint (phase 2)
      { message: '' },
      { message: 'hinted response' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      brokenResponses: { hintAfter: 2, maxHints: 2 },
    };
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    const result = await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    // The final response should be the hinted response
    expect(result).toBe('hinted response');

    // Notice events should have been emitted for broken responses
    const noticeEvents = events.filter(e => e.kind === 'notice');
    // First 2: no-hint retries (phase 1)
    // 3rd: hint retry (phase 2)
    expect(noticeEvents.length).toBeGreaterThanOrEqual(3);
    expect(noticeEvents[0].content).toContain('Degenerate response (empty)');
    expect(noticeEvents[0].content).toContain('retrying');
  });

  it('emits a notice for reasoning-only responses', async () => {
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => '',
    });
    const provider = makeProvider([
      // Reasoning-only response (has reasoning but no message, no tool calls)
      { message: '', reasoning: 'Let me think about this...' },
      // Then a good response
      { message: 'Here is my answer' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      reasoningOnlyResponses: { hintAfter: 4, maxHints: 2 },
    };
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    const result = await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    expect(result).toBe('Here is my answer');
    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents.length).toBe(1);
    expect(noticeEvents[0].content).toContain('reasoning-only');
  });

  it('returns empty string when broken-response limit is reached without callback', async () => {
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => '',
    });
    // 2 phase 1 + 2 phase 2 + limit = 4 total empty responses, then hard limit
    const provider = makeProvider([
      { message: '' },
      { message: '' },
      { message: '' },
      { message: '' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      brokenResponses: { hintAfter: 2, maxHints: 2 },
    };
    const sessionManager = createSessionManager();
    const budgetService = makeBudgetService(provider);
    const conversation = createConversationService({
      engine: engine as unknown as DronePluginEngine,
      config,
      logger: silentLogger(),
      sessionManager,
      budgetService,
      // No onBrokenResponseLimitReached callback
    });
    (engine as { getCapability: (id: string) => unknown }).getCapability = (
      id: string
    ) => (id === 'llm' ? llm : undefined);

    const result = await conversation.sendUserMessage('test');
    expect(result).toBe('');
  });

  it('calls onBrokenResponseLimitReached when hard limit is reached', async () => {
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => '',
    });
    const provider = makeProvider([
      { message: '' },
      { message: '' },
      { message: '' },
      { message: '' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      brokenResponses: { hintAfter: 2, maxHints: 2 },
    };
    const sessionManager = createSessionManager();
    const budgetService = makeBudgetService(provider);

    const limitReached = vi.fn(async () => false);
    const conversation = createConversationService({
      engine: engine as unknown as DronePluginEngine,
      config,
      logger: silentLogger(),
      sessionManager,
      budgetService,
      onBrokenResponseLimitReached: limitReached,
    });
    (engine as { getCapability: (id: string) => unknown }).getCapability = (
      id: string
    ) => (id === 'llm' ? llm : undefined);

    const result = await conversation.sendUserMessage('test');
    expect(result).toBe('');
    expect(limitReached).toHaveBeenCalledWith('empty');
  });
});

// ---------------------------------------------------------------------------
// Feature 2: Identical tool-call streak detection
// ---------------------------------------------------------------------------

describe('createConversationService — identical tool-call streak detection', () => {
  it('resets streak when tool calls differ', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'content',
    });
    // Call file__read with different paths — streak should not grow
    const provider = makeProvider([
      {
        toolCalls: [
          { id: 'call-1', name: 'file__read', arguments: { path: '/a' } },
        ],
      },
      {
        toolCalls: [
          { id: 'call-2', name: 'file__read', arguments: { path: '/b' } },
        ],
      },
      { message: 'Done' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      identicalToolCalls: { hintAfter: 2, maxHints: 3 },
    };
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    const result = await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    expect(result).toBe('Done');
    // No notice events — streak was reset each time due to different args
    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents).toHaveLength(0);
  });

  it('emits notice and nudge when identical tool call is repeated beyond hintAfter', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'content',
    });
    // Same tool call repeated 4 times (hintAfter=2, so 3rd triggers nudge)
    const provider = makeProvider([
      {
        toolCalls: [
          { id: 'call-1', name: 'file__read', arguments: { path: '/a' } },
        ],
      },
      {
        toolCalls: [
          { id: 'call-2', name: 'file__read', arguments: { path: '/a' } },
        ],
      },
      {
        toolCalls: [
          { id: 'call-3', name: 'file__read', arguments: { path: '/a' } },
        ],
      },
      { message: 'Final answer' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      identicalToolCalls: { hintAfter: 2, maxHints: 3 },
    };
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    const result = await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    expect(result).toBe('Final answer');
    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents.length).toBeGreaterThanOrEqual(1);
    expect(noticeEvents[0].content).toContain('repeated identical tool call');
  });

  it('resets stuck detectors via resetStuckDetectors()', async () => {
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => '',
    });
    const provider = makeProvider([{ message: 'hello' }]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = defaultGuardrail;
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
    ) => (id === 'llm' ? llm : undefined);

    // resetStuckDetectors should not throw
    expect(() => conversation.resetStuckDetectors()).not.toThrow();
  });

  it('throws error when identical tool call limit is reached without callback', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'content',
    });
    // hintAfter=2, maxHints=0 → limit reached at streak=3 (2+0+1)
    const responses: DroneChatResponse[] = [];
    for (let i = 0; i < 10; i++) {
      responses.push({
        toolCalls: [
          { id: `call-${i}`, name: 'file__read', arguments: { path: '/a' } },
        ],
      });
    }
    const provider = makeProvider(responses);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      identicalToolCalls: { hintAfter: 2, maxHints: 0 },
    };
    const sessionManager = createSessionManager();
    const budgetService = makeBudgetService(provider);
    const conversation = createConversationService({
      engine: engine as unknown as DronePluginEngine,
      config,
      logger: silentLogger(),
      sessionManager,
      budgetService,
      // No onIdenticalToolCallLimitReached callback
    });
    (engine as { getCapability: (id: string) => unknown }).getCapability = (
      id: string
    ) => (id === 'llm' ? llm : undefined);

    await expect(conversation.sendUserMessage('test')).rejects.toThrow(
      'appears stuck'
    );
  });
});

// ---------------------------------------------------------------------------
// Parallel duplicate tool-call dedup guardrail
// ---------------------------------------------------------------------------

describe('createConversationService — parallel duplicate tool-call dedup', () => {
  it('deduplicates a batch of identical parallel calls and emits one notice per group', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'content',
    });
    // One response with three identical parallel calls plus a final answer.
    const provider = makeProvider([
      {
        toolCalls: [
          { id: 'call-1', name: 'file__read', arguments: { path: '/a' } },
          { id: 'call-2', name: 'file__read', arguments: { path: '/a' } },
          { id: 'call-3', name: 'file__read', arguments: { path: '/a' } },
        ],
      },
      { message: 'Done' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    const result = await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    expect(result).toBe('Done');
    // The three identical calls collapse to one execution.
    expect(engine.__executeMock).toHaveBeenCalledTimes(1);
    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents).toHaveLength(1);
    expect(noticeEvents[0].content).toContain(
      'Deduplicated 2 identical parallel'
    );
    expect(noticeEvents[0].content).toContain('file__read');
  });

  it('collapses only duplicate groups and keeps distinct calls', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
        {
          name: 'file__write',
          description: 'write a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'ok',
    });
    const provider = makeProvider([
      {
        toolCalls: [
          { id: 'call-1', name: 'file__read', arguments: { path: '/a' } },
          { id: 'call-2', name: 'file__read', arguments: { path: '/a' } },
          { id: 'call-3', name: 'file__read', arguments: { path: '/b' } },
          { id: 'call-4', name: 'file__write', arguments: { path: '/c' } },
        ],
      },
      { message: 'Done' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    // /a duplicate collapsed; /b and write /c kept. So 3 executions.
    expect(engine.__executeMock).toHaveBeenCalledTimes(3);
    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents).toHaveLength(1);
    expect(noticeEvents[0].content).toContain('file__read');
  });

  it('passes the batch through unchanged when disabled', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'content',
    });
    const provider = makeProvider([
      {
        toolCalls: [
          { id: 'call-1', name: 'file__read', arguments: { path: '/a' } },
          { id: 'call-2', name: 'file__read', arguments: { path: '/a' } },
          { id: 'call-3', name: 'file__read', arguments: { path: '/a' } },
        ],
      },
      { message: 'Done' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      deduplicateToolCalls: { enabled: false },
    };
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    // All three run; no dedup notice.
    expect(engine.__executeMock).toHaveBeenCalledTimes(3);
    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// Feature 3: Assistant text before tool calls
// ---------------------------------------------------------------------------

describe('createConversationService — assistant text emitted before toolCallBatch', () => {
  it('emits assistantMessage event before toolCallBatch when response has text and tool calls', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'content',
    });
    const provider = makeProvider([
      {
        message: 'Let me read that file for you.',
        toolCalls: [
          { id: 'call-1', name: 'file__read', arguments: { path: '/a' } },
        ],
      },
      { message: 'Here is the result.' },
    ]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    // Find the indices of assistantMessage and toolCallBatch
    const assistantMsgIdx = events.findIndex(
      e => e.kind === 'assistantMessage'
    );
    const toolCallBatchIdx = events.findIndex(e => e.kind === 'toolCallBatch');

    expect(assistantMsgIdx).toBeGreaterThanOrEqual(0);
    expect(toolCallBatchIdx).toBeGreaterThanOrEqual(0);
    expect(assistantMsgIdx).toBeLessThan(toolCallBatchIdx);
  });
});

// ---------------------------------------------------------------------------
// Config schema validation
// ---------------------------------------------------------------------------

describe('guardrail config defaults', () => {
  it('includes default guardrail config in createDefaultAgentConfig', () => {
    const config = createDefaultAgentConfig();
    const guardrail = config.session.guardrail;
    expect(guardrail).toBeDefined();
    expect(guardrail?.brokenResponses?.hintAfter).toBe(2);
    expect(guardrail?.brokenResponses?.maxHints).toBe(2);
    expect(guardrail?.reasoningOnlyResponses?.hintAfter).toBe(4);
    expect(guardrail?.reasoningOnlyResponses?.maxHints).toBe(2);
    expect(guardrail?.identicalToolCalls?.hintAfter).toBe(2);
    expect(guardrail?.identicalToolCalls?.maxHints).toBe(3);
    expect(guardrail?.deduplicateToolCalls?.enabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Notice event emission
// ---------------------------------------------------------------------------

describe('createConversationService — notice event emission', () => {
  it('emits notice events with kind "notice" and content string', async () => {
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => '',
    });
    const provider = makeProvider([{ message: '' }, { message: 'got it' }]);
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      brokenResponses: { hintAfter: 2, maxHints: 2 },
    };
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
    ) => (id === 'llm' ? llm : undefined);

    const events: DroneConversationEvent[] = [];
    await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents.length).toBeGreaterThanOrEqual(1);
    expect(typeof noticeEvents[0].content).toBe('string');
    expect(noticeEvents[0].content.length).toBeGreaterThan(0);
  });
});

// ---------------------------------------------------------------------------
// Malformed tool-call arguments (degenerate-response tier)
// ---------------------------------------------------------------------------

describe('createConversationService — malformed tool-call arguments guardrail', () => {
  function makeMalformedResponse(): DroneChatResponse {
    return {
      message: 'Storing the entry now.',
      toolCalls: [{ id: 'call_1', name: 'memory__manage', arguments: {} }],
      malformedToolCalls: ['memory__manage'],
    };
  }

  function makeService(
    provider: ReturnType<typeof makeProvider>,
    engine: ReturnType<typeof createMockEngine>,
    options?: {
      onBrokenResponseLimitReached?: (label: string) => Promise<boolean>;
    }
  ) {
    const llm = makeLlmCapability(provider);
    const config = createDefaultAgentConfig();
    config.session.guardrail = {
      ...defaultGuardrail,
      brokenResponses: { hintAfter: 2, maxHints: 2 },
    };
    const sessionManager = createSessionManager();
    const budgetService = makeBudgetService(provider);
    const conversation = createConversationService({
      engine: engine as unknown as DronePluginEngine,
      config,
      logger: silentLogger(),
      sessionManager,
      budgetService,
      onBrokenResponseLimitReached: options?.onBrokenResponseLimitReached,
    });
    (engine as { getCapability: (id: string) => unknown }).getCapability = (
      id: string
    ) => (id === 'llm' ? llm : undefined);
    return { conversation, sessionManager };
  }

  it('retries a malformed response without executing the tool or appending its turn', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'memory__manage',
          description: 'manage memory',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      executeToolImpl: async () => 'executed',
    });
    const provider = makeProvider([
      makeMalformedResponse(),
      { message: 'recovered' },
    ]);
    const { conversation, sessionManager } = makeService(provider, engine);

    const events: DroneConversationEvent[] = [];
    const result = await conversation.sendUserMessage('test', event => {
      events.push(event);
    });

    expect(result).toBe('recovered');
    // The malformed call must never reach tool execution.
    expect(engine.__executeMock).not.toHaveBeenCalled();
    // The distinct tier label appears in the retry notice.
    const noticeEvents = events.filter(e => e.kind === 'notice');
    expect(noticeEvents[0].content).toBe(
      'Degenerate response (malformed tool-call arguments), retrying (1/2)'
    );
    // No tool messages, and the malformed response's assistant text is discarded.
    const messages = sessionManager.getMessages();
    expect(messages.every(m => m.role !== 'tool')).toBe(true);
    expect(
      messages.some(
        m => m.role === 'assistant' && m.content === 'Storing the entry now.'
      )
    ).toBe(false);
  });

  it('calls onBrokenResponseLimitReached with the malformed label after limits', async () => {
    const engine = createMockEngine({
      tools: [],
      executeToolImpl: async () => '',
    });
    const provider = makeProvider([
      makeMalformedResponse(),
      makeMalformedResponse(),
      makeMalformedResponse(),
      makeMalformedResponse(),
    ]);
    const limitReached = vi.fn(async () => false);
    const { conversation } = makeService(provider, engine, {
      onBrokenResponseLimitReached: limitReached,
    });

    const result = await conversation.sendUserMessage('test');
    expect(result).toBe('');
    expect(limitReached).toHaveBeenCalledWith('malformed tool-call arguments');
  });

  it('resets the malformed counter after a healthy response', async () => {
    const engine = createMockEngine({
      tools: [
        {
          name: 'tool_a',
          description: 'test tool',
          inputSchema: { type: 'object', properties: {} },
        },
      ],
      executeToolImpl: async () => 'tool result',
    });
    // Healthy responses carry tool calls (with differing arguments so the
    // identical-call streak guardrail stays idle): a text-only healthy
    // response would end the round instead of continuing the loop.
    const healthyCall = (n: number): DroneChatResponse => ({
      message: '',
      toolCalls: [{ id: `call_h${n}`, name: 'tool_a', arguments: { n } }],
    });
    const provider = makeProvider([
      makeMalformedResponse(),
      healthyCall(1),
      makeMalformedResponse(),
      healthyCall(2),
      { message: 'done' },
    ]);
    const { conversation } = makeService(provider, engine);

    const events: DroneConversationEvent[] = [];
    const result = await conversation.sendUserMessage('test', event => {
      events.push(event);
    });
    expect(result).toBe('done');

    const noticeEvents = events.filter(e => e.kind === 'notice');
    const retryNotices = noticeEvents
      .map(e => e.content)
      .filter(c =>
        c.startsWith('Degenerate response (malformed tool-call arguments)')
      );
    expect(retryNotices).toEqual([
      'Degenerate response (malformed tool-call arguments), retrying (1/2)',
      'Degenerate response (malformed tool-call arguments), retrying (1/2)',
    ]);
  });
});

// ---------------------------------------------------------------------------
// System-reminder envelope delivery
// ---------------------------------------------------------------------------

describe('createConversationService — system-reminder envelope delivery', () => {
  async function runGuardrailLoop(options: {
    provider: ReturnType<typeof makeProvider>;
    budgetService: ContextBudgetService;
    configure?: (config: ReturnType<typeof createDefaultAgentConfig>) => void;
  }): Promise<void> {
    const engine = createMockEngine({
      tools: [
        {
          name: 'file__read',
          description: 'read a file',
          inputSchema: {
            type: 'object',
            properties: { path: { type: 'string' } },
          },
        },
      ],
      executeToolImpl: async () => 'content',
    });
    const llm = makeLlmCapability(options.provider);
    const config = createDefaultAgentConfig();
    options.configure?.(config);
    const sessionManager = createSessionManager();
    const conversation = createConversationService({
      engine: engine as unknown as DronePluginEngine,
      config,
      logger: silentLogger(),
      sessionManager,
      budgetService: options.budgetService,
    });
    (engine as { getCapability: (id: string) => unknown }).getCapability = (
      id: string
    ) => (id === 'llm' ? llm : undefined);

    await conversation.sendUserMessage('test');
  }

  const identicalCallResponses: DroneChatResponse[] = [
    {
      toolCalls: [
        { id: 'call-1', name: 'file__read', arguments: { path: '/a' } },
      ],
    },
    {
      toolCalls: [
        { id: 'call-2', name: 'file__read', arguments: { path: '/a' } },
      ],
    },
    {
      toolCalls: [
        { id: 'call-3', name: 'file__read', arguments: { path: '/a' } },
      ],
    },
    { message: 'Final answer' },
  ];

  it('delivers the identical-call nudge inside the trailing user envelope', async () => {
    const provider = makeProvider([...identicalCallResponses]);
    const budgetService = makeBudgetServiceWithFooter(provider);
    await runGuardrailLoop({
      provider,
      budgetService,
      configure: config => {
        config.session.guardrail = {
          ...defaultGuardrail,
          identicalToolCalls: { hintAfter: 2, maxHints: 3 },
        };
      },
    });

    const messages = findEnvelopeRequest(
      provider,
      'You appear to be stuck in a loop'
    );
    const trailing = messages[messages.length - 1];
    expect(trailing.role).toBe('user');
    expect(trailing.content.startsWith('<system-reminder>')).toBe(true);
    expect(trailing.content.endsWith('</system-reminder>')).toBe(true);
    expect(trailing.content.includes('You appear to be stuck in a loop')).toBe(
      true
    );
    // Footer content folds into the SAME envelope as the nudge.
    expect(trailing.content.includes('footer-fragment')).toBe(true);
  });

  it('delivers the broken-response hint inside the trailing user envelope', async () => {
    const provider = makeProvider([
      { message: '' },
      { message: '' },
      { message: '' },
      { message: 'recovered' },
    ]);
    const budgetService = makeBudgetService(provider);
    await runGuardrailLoop({
      provider,
      budgetService,
      configure: config => {
        config.session.guardrail = {
          ...defaultGuardrail,
          brokenResponses: { hintAfter: 2, maxHints: 2 },
        };
      },
    });

    const messages = findEnvelopeRequest(
      provider,
      'Your last response was empty'
    );
    const trailing = messages[messages.length - 1];
    expect(trailing.role).toBe('user');
    expect(trailing.content.startsWith('<system-reminder>')).toBe(true);
    expect(trailing.content.endsWith('</system-reminder>')).toBe(true);
    expect(trailing.content.includes('Your last response was empty')).toBe(
      true
    );
  });

  it('keeps every system message in the leading header block, after the session turns none follow', async () => {
    const provider = makeProvider([...identicalCallResponses]);
    const budgetService = makeBudgetServiceWithFooter(provider);
    await runGuardrailLoop({
      provider,
      budgetService,
      configure: config => {
        config.session.guardrail = {
          ...defaultGuardrail,
          identicalToolCalls: { hintAfter: 2, maxHints: 3 },
        };
      },
    });

    const messages = findEnvelopeRequest(
      provider,
      'You appear to be stuck in a loop'
    );
    const firstSessionIndex = messages.findIndex(
      message => message.role === 'user' || message.role === 'assistant'
    );
    expect(firstSessionIndex).toBeGreaterThanOrEqual(0);
    const lastSystemIndex = messages.reduce(
      (last, message, index) => (message.role === 'system' ? index : last),
      -1
    );
    expect(lastSystemIndex).toBeLessThan(firstSessionIndex);
  });
});

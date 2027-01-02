import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DronePluginEngine } from '../src/runtime/plugin-engine.js';
import {
  createDefaultAgentConfig,
  type DroneChatResponse,
  type DroneContextWindowInfo,
  type DroneImageContent,
  type DroneLlmCapability,
  type DroneLlmProvider,
  type DroneReasoningLevel,
  type DroneReferenceCapability,
  type DroneToolResult,
} from 'drone-core';
import { createConversationService } from '../src/runtime/conversation-service.js';
import { createContextBudgetService } from '../src/runtime/context-budget-service.js';
import type { ContextBudgetService } from '../src/runtime/context-budget-service.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { createReferenceCapability } from '../src/runtime/reference-expansion/index.js';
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

function makeBudgetService(provider: DroneLlmProvider): ContextBudgetService {
  return createContextBudgetService({
    config: createDefaultAgentConfig(),
    renderPromptFragments: async () => [],
    getProvider: () => provider,
    getModel: () => 'fake',
  });
}

type LlmOverrides = {
  hasVision?: boolean;
  describeImages?: (
    images: DroneImageContent[]
  ) => Promise<DroneImageContent[]>;
  supportsImagesInToolResults?: boolean;
};

function makeLlmCapability(
  provider: DroneLlmProvider,
  overrides: LlmOverrides = {}
): DroneLlmCapability {
  const describeImages =
    overrides.describeImages ?? (async (images: DroneImageContent[]) => images);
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
    hasVision: () => overrides.hasVision ?? false,
    describeImages,
    getUsageLedger: () => [],
  };
}

type Harness = {
  conversation: ReturnType<typeof createConversationService>;
  provider: ReturnType<typeof makeProvider>;
  llm: DroneLlmCapability;
  sessionManager: ReturnType<typeof createSessionManager>;
  send: (prompt: string) => Promise<string>;
};

async function setup(options: {
  chatResponses: DroneChatResponse[];
  llmOverrides?: LlmOverrides;
  logEnabled?: boolean;
  swarmActive?: boolean;
  maxImagesPerMessage?: number;
  referenceCapability?: DroneReferenceCapability;
  executeToolImpl?: () => Promise<string | DroneToolResult>;
}): Promise<Harness> {
  const engine = createMockEngine({
    tools: [
      {
        name: 'read_image',
        description: 'read an image',
        inputSchema: {
          type: 'object',
          properties: { path: { type: 'string' } },
          required: ['path'],
          additionalProperties: false,
        },
      },
    ],
    executeToolImpl:
      options.executeToolImpl ??
      (async () =>
        ({
          content: JSON.stringify({
            path: '/tmp/test.png',
            mimeType: 'image/png',
            size: 100,
          }),
          images: [{ mimeType: 'image/png', data: 'base64data' }],
        }) satisfies DroneToolResult),
  });
  const provider = makeProvider(options.chatResponses);
  const llm = makeLlmCapability(provider, options.llmOverrides);
  const config = createDefaultAgentConfig();
  if (options.logEnabled !== undefined) config.log.enabled = options.logEnabled;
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
    if (id === 'swarm' && options.swarmActive)
      return { getBeaconUrl: () => '' };
    if (id === 'reference') return options.referenceCapability;
    return undefined;
  };
  const send = (prompt: string) => conversation.sendUserMessage(prompt);
  return { conversation, provider, llm, sessionManager, send };
}

describe('conversation-service image describer (request seam)', () => {
  it('describes images lazily when the target model is non-vision', async () => {
    const describeImages = vi.fn(async (images: DroneImageContent[]) =>
      images.map(img => ({ ...img, description: 'a screenshot' }))
    );
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: false, describeImages },
      logEnabled: false,
    });
    await h.send('look at this');
    // The describer should have been invoked once (lazy, once-cached).
    expect(describeImages).toHaveBeenCalledTimes(1);
    // The stored user message (image appended as a user message) should carry
    // the description.
    const messages = h.sessionManager.getMessages();
    const userMsg = messages.find(m => m.role === 'user' && m.images);
    expect(userMsg?.images?.[0].description).toBe('a screenshot');
  });

  it('describes across a multi-tool batch in parallel (D1 Promise.all)', async () => {
    // Two tool calls in one batch, each producing an image. With the
    // durability gate on, the eager describe at append must run the two
    // describe calls concurrently (Promise.all), not serially.
    let active = 0;
    let maxActive = 0;
    const describeImages = vi.fn(async (images: DroneImageContent[]) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise(resolve => setTimeout(resolve, 10));
      active -= 1;
      return images.map(img => ({ ...img, description: 'parallel desc' }));
    });
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/a.png' },
            },
            {
              id: 'call-2',
              name: 'read_image',
              arguments: { path: '/tmp/b.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: true, describeImages },
      logEnabled: true,
    });
    await h.send('look at these');
    // Two separate describe calls (one per tool result), run concurrently.
    expect(describeImages).toHaveBeenCalledTimes(2);
    expect(maxActive).toBeGreaterThan(1);
  });

  it('does NOT describe when the target model is vision-capable (unless durability gate)', async () => {
    const describeImages = vi.fn(async (images: DroneImageContent[]) => images);
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: true, describeImages },
      logEnabled: false,
    });
    await h.send('look at this');
    expect(describeImages).not.toHaveBeenCalled();
  });

  it('eagerly describes at append when the durability gate is on (log enabled)', async () => {
    const describeImages = vi.fn(async (images: DroneImageContent[]) =>
      images.map(img => ({ ...img, description: 'persisted desc' }))
    );
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: true, describeImages },
      logEnabled: true,
    });
    await h.send('look at this');
    // Durability gate forces eager describe even for vision targets.
    expect(describeImages).toHaveBeenCalledTimes(1);
    const messages = h.sessionManager.getMessages();
    const userMsg = messages.find(m => m.role === 'user' && m.images);
    expect(userMsg?.images?.[0].description).toBe('persisted desc');
  });

  it('eagerly describes at append when swarm is active', async () => {
    const describeImages = vi.fn(async (images: DroneImageContent[]) =>
      images.map(img => ({ ...img, description: 'swarm desc' }))
    );
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: true, describeImages },
      swarmActive: true,
    });
    await h.send('look at this');
    expect(describeImages).toHaveBeenCalledTimes(1);
  });

  it('is idempotent: second send reuses the stored description', async () => {
    const describeImages = vi.fn(async (images: DroneImageContent[]) =>
      images.map(img => ({ ...img, description: 'cached desc' }))
    );
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'first' },
        { message: 'second' },
      ],
      llmOverrides: { hasVision: false, describeImages },
      logEnabled: false,
    });
    await h.send('look at this');
    await h.send('again');
    // Only the first send should have described (once-cached).
    expect(describeImages).toHaveBeenCalledTimes(1);
  });

  it('fails open: describer failure leaves the image undescribed', async () => {
    const describeImages = vi.fn(async () => {
      throw new Error('describer down');
    });
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: false, describeImages },
      logEnabled: false,
    });
    await h.send('look at this');
    const messages = h.sessionManager.getMessages();
    const userMsg = messages.find(m => m.role === 'user' && m.images);
    expect(userMsg?.images?.[0].description).toBeUndefined();
  });

  it('describes an IMAGE REFERENCE on a user turn for a non-vision model', async () => {
    // The `@pic.png` reference attaches the image to the USER turn; the
    // describe/present pipeline is role-agnostic, so a non-vision model must
    // still receive the description exactly as it would for a tool result.
    const dir = await mkdtemp(path.join(tmpdir(), 'ref-describer-'));
    try {
      const png = Buffer.from([
        0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00,
      ]);
      await writeFile(path.join(dir, 'pic.png'), png);
      const describeImages = vi.fn(async (images: DroneImageContent[]) =>
        images.map(img => ({ ...img, description: 'a tiny png' }))
      );
      const h = await setup({
        chatResponses: [{ message: 'done' }],
        llmOverrides: { hasVision: false, describeImages },
        logEnabled: false,
        referenceCapability: createReferenceCapability({
          cwd: dir,
          homedir: dir,
        }),
      });

      await h.send('describe @pic.png');

      // The describer ran for the user-turn image (role-agnostic path).
      expect(describeImages).toHaveBeenCalledTimes(1);
      const userTurn = h.sessionManager
        .getMessages()
        .find(m => m.role === 'user' && m.content.includes('@pic.png'));
      expect(userTurn?.images).toHaveLength(1);
      expect(userTurn?.images?.[0].description).toBe('a tiny png');
      // The non-vision request carries the description text and omits the image.
      const lastChat = h.provider.__chatMock.mock.calls.at(-1)?.[0];
      const sent = lastChat.messages.find(
        (m: { role: string; content: string }) =>
          m.role === 'user' && m.content.includes('a tiny png')
      );
      expect(sent).toBeDefined();
      expect(sent.images).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('conversation-service presentation stripping (D11)', () => {
  it('non-vision target receives the description in content, image omitted', async () => {
    const describeImages = vi.fn(async (images: DroneImageContent[]) =>
      images.map(img => ({ ...img, description: 'a red circle' }))
    );
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: false, describeImages },
      logEnabled: false,
    });
    await h.send('look at this');
    // The provider.chat() request for the non-vision target should carry the
    // description in content and omit the image.
    const lastChat = h.provider.__chatMock.mock.calls.at(-1)?.[0];
    const userMsg = lastChat.messages.find(
      (m: { role: string; content: string }) =>
        m.role === 'user' && m.content.includes('a red circle')
    );
    expect(userMsg).toBeDefined();
    expect(userMsg.content).toContain('a red circle');
    expect(userMsg.images).toBeUndefined();
  });

  it('vision target receives the image via images[] and blob stripped from content', async () => {
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: true },
      logEnabled: false,
    });
    await h.send('look at this');
    const lastChat = h.provider.__chatMock.mock.calls.at(-1)?.[0];
    const userMsg = lastChat.messages.find(
      (m: { role: string; images?: unknown }) => m.role === 'user' && m.images
    );
    expect(userMsg).toBeDefined();
    expect(userMsg.images).toHaveLength(1);
    // The base64 blob should be stripped from content (marker left).
    expect(userMsg.content).not.toContain('base64data');
  });
});

describe('conversation-service per-message image count cap', () => {
  it('keeps first-N images and appends an omission marker over the cap', async () => {
    const images = Array.from({ length: 25 }, (_, i) => ({
      mimeType: 'image/png',
      data: `img-${i}`,
    }));
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: true },
      logEnabled: false,
      maxImagesPerMessage: 20,
      executeToolImpl: async () => ({ content: 'many images', images }),
    });
    await h.send('look at this');
    // The stored tool result message should carry only the first 20 images.
    const messages = h.sessionManager.getMessages();
    const userMsg = messages.find(m => m.role === 'user' && m.images);
    expect(userMsg?.images).toHaveLength(20);
    expect(userMsg?.images?.[0].data).toBe('img-0');
    expect(userMsg?.images?.[19].data).toBe('img-19');
  });

  it('appends the omission marker to the tool result content', async () => {
    const images = Array.from({ length: 23 }, (_, i) => ({
      mimeType: 'image/png',
      data: `img-${i}`,
    }));
    const h = await setup({
      chatResponses: [
        {
          toolCalls: [
            {
              id: 'call-1',
              name: 'read_image',
              arguments: { path: '/tmp/test.png' },
            },
          ],
        },
        { message: 'done' },
      ],
      llmOverrides: { hasVision: false },
      logEnabled: true,
      maxImagesPerMessage: 20,
      executeToolImpl: async () => ({ content: 'many images', images }),
    });
    await h.send('look at this');
    // The tool result content should carry the omission marker (23 - 20 = 3).
    const messages = h.sessionManager.getMessages();
    const toolMsg = messages.find(m => m.role === 'tool');
    expect(toolMsg?.content).toContain(
      '[3 additional images omitted. Request a narrower/range selection to retrieve them.]'
    );
  });
});

describe('conversation-service orphan tool-message coercion (request seam)', () => {
  it('coerces an orphan tool message to a user message on the wire', async () => {
    const h = await setup({
      chatResponses: [{ message: 'done' }],
      llmOverrides: { hasVision: false },
      logEnabled: false,
    });
    // Simulate a session poisoned by a bare tool result (no tool_call_id and
    // no preceding assistant tool-call) — the /skills recall failure mode.
    h.sessionManager.appendToolResult('skills__recall', 'orphan skill body');
    await h.send('next question');

    const lastChat = h.provider.__chatMock.mock.calls.at(-1)?.[0];
    const messages = lastChat.messages as Array<{
      role: string;
      content: string;
      toolCallId?: string;
    }>;
    // No tool message lacking a tool_call_id may reach the provider.
    for (const msg of messages) {
      if (msg.role === 'tool') {
        expect(msg.toolCallId).toBeTruthy();
      }
    }
    // The orphan content survives, coerced into a user turn.
    const coerced = messages.find(
      m => m.role === 'user' && m.content.includes('orphan skill body')
    );
    expect(coerced).toBeDefined();
  });
});

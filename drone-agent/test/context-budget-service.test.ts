import { describe, expect, it } from 'vitest';
import {
  createDefaultAgentConfig,
  createRuntimeFlagRegistry,
  type DroneAgentConfig,
  type DroneChatMessage,
  type DroneContextWindowInfo,
  type DronePluginRegistration,
  type DronePromptFragment,
  type DroneSessionTurn,
} from 'drone-core';
import { createContextBudgetService } from '../src/runtime/context-budget-service.js';
import { startupPlugin } from '../src/plugins/startup.js';

async function captureStartupFragments(): Promise<DronePromptFragment[]> {
  const fragments: DronePromptFragment[] = [];
  const registration = {
    logger: { info: () => {}, warn: () => {}, error: () => {} },
    registerPromptFragment: (fragment: DronePromptFragment) => {
      fragments.push(fragment);
    },
    registerTool: () => {},
    offer: () => {},
    hooks: { onPluginsLoaded: () => {} },
  } as unknown as DronePluginRegistration;
  await startupPlugin.register(registration);
  return fragments;
}

async function renderStartupPhase(
  phase: 'header' | 'footer',
  fragments: DronePromptFragment[]
): Promise<string[]> {
  const rendered: string[] = [];
  for (const fragment of fragments.filter(item => item.phase === phase)) {
    const content = await fragment.render();
    if (content) {
      rendered.push(content);
    }
  }
  return rendered;
}

function makeBudgetService(
  flags?: () => ReturnType<typeof createRuntimeFlagRegistry>,
  config: DroneAgentConfig = createDefaultAgentConfig(),
  renderPromptFragmentsByPhase?: (
    phase: 'header' | 'footer'
  ) => Promise<string[]>
) {
  return createContextBudgetService({
    config,
    renderPromptFragments: async () => [],
    renderPromptFragmentsByPhase,
    getProvider: () => ({
      chat: async () => ({ message: '' }),
      getContextWindowInfo: async () => ({
        model: 'fake',
        contextWindowTokens: 100_000,
        source: 'config' as const,
      }),
    }),
    getModel: () => 'fake',
    runtimeFlags: flags,
  });
}

function makeTurn(content: string, kind?: 'summary'): DroneSessionTurn {
  return {
    id: content,
    messages: [{ role: 'user', content }],
    kind,
  };
}

describe('context-budget-service runtime flags injection', () => {
  it('excludes flags block when no registry is provided', async () => {
    const svc = makeBudgetService();
    const msgs = await svc.buildSystemMessages();
    expect(msgs.length).toBe(1);
    expect(msgs[0].content).not.toContain('Runtime Flags');
  });

  it('excludes flags block when registry is empty', async () => {
    const registry = createRuntimeFlagRegistry();
    const svc = makeBudgetService(() => registry);
    const msgs = await svc.buildSystemMessages();
    expect(msgs.length).toBe(1);
    expect(msgs[0].content).not.toContain('Runtime Flags');
  });

  it('includes flags block when registry has plugins flag', async () => {
    const registry = createRuntimeFlagRegistry();
    registry.set('plugins', 'exec, file, git, lsp');
    const svc = makeBudgetService(() => registry);
    const msgs = await svc.buildSystemMessages();
    expect(msgs.length).toBe(2);
    expect(msgs[0].content).not.toContain('Runtime Flags');
    expect(msgs[1].content).toContain('# Runtime Flags');
    expect(msgs[1].content).toContain('## Tool Management');
    expect(msgs[1].content).toContain('plugins: exec, file, git, lsp');
  });

  it('includes flags block for arbitrary flags', async () => {
    const registry = createRuntimeFlagRegistry();
    registry.set('debug', 'llm');
    const svc = makeBudgetService(() => registry);
    const msgs = await svc.buildSystemMessages();
    expect(msgs.length).toBe(2);
    expect(msgs[1].content).toContain('# Runtime Flags');
    expect(msgs[1].content).toContain('debug: llm');
  });

  it('builds headers and footers from phase-aware renderer', async () => {
    const svc = makeBudgetService(
      undefined,
      createDefaultAgentConfig(),
      async phase =>
        phase === 'header'
          ? ['header one', 'header two']
          : ['# Footer One', '# Footer Two']
    );

    const headerMessages = await svc.buildSystemMessages();
    const footerMessages = await svc.buildFooterMessages();

    expect(headerMessages.map(msg => msg.content)).toEqual([
      createDefaultAgentConfig().systemPrompt,
      'header one',
      'header two',
    ]);
    // Multiple footer fragments merge into a single trailing user message.
    // The conversation service wraps this content in one `<system-reminder>`
    // envelope together with any active guardrail nudges and drained one-shot
    // reminders; the footer builder itself emits bare content, untagged.
    // Topic delineation is preserved via each fragment's top-level `# Heading`.
    expect(footerMessages).toEqual([
      {
        role: 'user',
        content: '# Footer One\n\n# Footer Two',
      },
    ]);
  });

  it('returns no footer messages when no footer fragments render', async () => {
    const svc = makeBudgetService(
      undefined,
      createDefaultAgentConfig(),
      async phase => (phase === 'header' ? ['header one'] : [])
    );

    const footerMessages = await svc.buildFooterMessages();
    expect(footerMessages).toEqual([]);
  });
});

describe('context-budget-service startup system-reminder instruction fragment', () => {
  it('registers a header fragment that names the pseudo-tag', async () => {
    const fragments = await captureStartupFragments();
    const instruction = fragments.find(
      fragment => fragment.key === 'system-reminder-instruction'
    );
    expect(instruction).toBeDefined();
    expect(instruction?.phase).toBe('header');

    const rendered = await instruction?.render();
    expect(typeof rendered).toBe('string');
    expect(rendered).toContain('# System Reminders');
    expect(rendered).toContain('<system-reminder>');
  });

  it('keeps the instruction in the assembled header when systemPrompt is replaced', async () => {
    const fragments = await captureStartupFragments();
    const customConfig = createDefaultAgentConfig({
      systemPrompt: 'You are a custom persona.',
    });
    const svc = makeBudgetService(undefined, customConfig, phase =>
      renderStartupPhase(phase, fragments)
    );

    const headerMessages = await svc.buildSystemMessages();
    const contents = headerMessages.map(message => message.content);

    expect(contents[0]).toBe('You are a custom persona.');
    const instructionIndex = contents.findIndex(content =>
      content.includes('# System Reminders')
    );
    expect(instructionIndex).toBeGreaterThanOrEqual(0);
    expect(contents[instructionIndex]).toContain('<system-reminder>');
  });
});

describe('context-budget-service evaluateSafetyTrim', () => {
  // contextWindowTokens 500 - responseReserveTokens 100 => maxPromptTokens 400.
  const config = createDefaultAgentConfig({
    session: {
      contextWindowTokens: 500,
      responseReserveTokens: 100,
      maxToolIterations: 50,
      maxImageSizeBytes: 20 * 1024 * 1024,
      promptOnToolIterationLimit: false,
      maxToolResultTokensPercent: 15,
      guardrail: {
        brokenResponses: { hintAfter: 2, maxHints: 2 },
        reasoningOnlyResponses: { hintAfter: 4, maxHints: 2 },
        identicalToolCalls: { hintAfter: 2, maxHints: 3 },
      },
      retry: {
        maxRetries: 3,
        maxWaitMs: 30000,
        promptOnError: true,
        backoffBaseMs: 1000,
        backoffFactor: 2,
      },
    },
  });
  const contextWindow: DroneContextWindowInfo = {
    model: 'fake',
    contextWindowTokens: 500,
    source: 'config',
  };
  const systemMessages: DroneChatMessage[] = [{ role: 'system', content: 'x' }];

  it('reports no trim needed when the budget fits', () => {
    const svc = makeBudgetService(undefined, config);
    const evaluation = svc.evaluateSafetyTrim({
      systemMessages,
      contextWindow,
      turns: [makeTurn('hi')],
      tools: [],
    });
    expect(evaluation).toEqual({ requiresTrim: false });
  });

  it('skips a summary between non-summary turns when counting droppable turns', () => {
    const svc = makeBudgetService(undefined, config);
    const turns = [
      makeTurn('a'.repeat(800)),
      makeTurn('b'.repeat(800)),
      makeTurn('S', 'summary'),
      makeTurn('c'.repeat(800)),
    ];
    const evaluation = svc.evaluateSafetyTrim({
      systemMessages,
      contextWindow,
      turns,
      tools: [],
    });
    expect(evaluation).toEqual({
      requiresTrim: true,
      requiredDropTurnCount: 2,
    });
  });

  it('skips a head summary and counts the non-summary turns after it as droppable', () => {
    const svc = makeBudgetService(undefined, config);
    const turns = [
      makeTurn('S', 'summary'),
      makeTurn('a'.repeat(800)),
      makeTurn('b'.repeat(800)),
    ];
    const evaluation = svc.evaluateSafetyTrim({
      systemMessages,
      contextWindow,
      turns,
      tools: [],
    });
    expect(evaluation).toEqual({
      requiresTrim: true,
      requiredDropTurnCount: 1,
    });
  });

  it('returns null when dropping all non-summary turns still exceeds the budget', () => {
    const svc = makeBudgetService(undefined, config);
    const hugeSystem: DroneChatMessage[] = [
      { role: 'system', content: 'z'.repeat(2000) },
    ];
    const turns = [makeTurn('a'.repeat(800)), makeTurn('b'.repeat(800))];
    const evaluation = svc.evaluateSafetyTrim({
      systemMessages: hugeSystem,
      contextWindow,
      turns,
      tools: [],
    });
    expect(evaluation).toBeNull();
  });
});

/**
 * Tests for streaming delta coalescing and streamReset in the App tail region.
 *
 * The App subscribes to conversation events via the engine. We capture that
 * callback and drive the delta sequence, then poll for the expected frame
 * (never a fixed tick — Ink renders asynchronously).
 */

import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { App } from '../src/tui/app.js';
import type { DroneTuiOptions } from '../src/tui/types.js';
import type { ConversationEvent } from '../src/runtime/conversation-service.js';
import { silentLogger } from './helpers.js';

type ConvEvent = ConversationEvent;

async function waitUntilFrame(
  inst: ReturnType<typeof render>,
  predicate: (frame: string) => boolean,
  timeoutMs = 1000
): Promise<string> {
  const start = Date.now();
  let frame = inst.lastFrame() ?? '';
  while (!predicate(frame) && Date.now() - start < timeoutMs) {
    await new Promise(r => setTimeout(r, 10));
    frame = inst.lastFrame() ?? '';
  }
  return frame;
}

describe('App streaming deltas', () => {
  let instance: ReturnType<typeof render> | null = null;
  let fire: ((e: ConvEvent) => void) | null = null;

  afterEach(() => {
    instance?.cleanup();
    instance = null;
    fire = null;
  });

  function makeApp() {
    const opts: DroneTuiOptions = {
      model: 'llama3.1:latest',
      logger: silentLogger(),
      engine: {
        listTools: () => [],
        listPlugins: () => [],
        getRegisteredPluginCount: () => 1,
        getRegisteredToolCount: () => 0,
        getMountedToolCount: () => 0,
        getCapability: () => undefined,
        getTool: () => undefined,
        runHooks: async () => {},
        executeTool: async () => 'ok',
        renderPromptFragments: async () => [],
        getConfig: () => {
          throw new Error('unused');
        },
        buildSystemMessages: async () => [],
        getHelpSnippets: () => [],
        dispatchSlashCommand: async () => false,
        onConversationEvent: cb => {
          fire = cb;
          return () => {};
        },
        setElicitation: () => {},
        runWorkflow: async () => ({ toolResult: '{}' }),
        getSlashCommands: () => [],
        classifySlashCommand: () => ({ kind: 'unknown' }),
      },
      conversation: {
        sendUserMessage: async () => 'reply',
        clearSession: () => {},
        getEstimatedContextUsagePercent: async () => 5,
        setModel: () => {},
        getModel: () => 'llama3.1:latest',
        getReasoningLevel: () => undefined,
        setReasoningLevel: () => {},
        enqueueUserMessage: () => {},
        cancelCurrentRequest: () => {},
        getDebugSubsystems: () => [],
        enableDebugSubsystem: () => {},
        disableDebugSubsystem: () => {},
      },
      sessionManager: {
        appendUserMessage: () => {},
        appendAssistantMessage: () => {},
        appendToolResult: () => {},
      },
    };
    instance = render(<App {...opts} />);
  }

  it('shows streamed assistant text before the complete event', async () => {
    makeApp();
    expect(fire).toBeTruthy();

    fire!({ kind: 'assistantMessageDelta', content: 'Hel' });
    fire!({ kind: 'assistantMessageDelta', content: 'lo' });

    const frame = await waitUntilFrame(instance!, f => f.includes('Hel'));
    expect(frame).toContain('Hel');
  });

  it('shows streamed reasoning text', async () => {
    makeApp();
    fire!({ kind: 'reasoningDelta', content: 'pon' });
    fire!({ kind: 'reasoningDelta', content: 'dering' });

    const frame = await waitUntilFrame(instance!, f => f.includes('ponder'));
    expect(frame).toContain('ponder');
  });

  it('removes the in-flight block on streamReset', async () => {
    makeApp();
    fire!({ kind: 'assistantMessageDelta', content: 'discard me' });
    await waitUntilFrame(instance!, f => f.includes('discard me'));

    fire!({ kind: 'streamReset' });

    const frame = await waitUntilFrame(
      instance!,
      f => !f.includes('discard me')
    );
    expect(frame).not.toContain('discard me');
  });
});

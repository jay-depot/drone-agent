/**
 * `images` forwarding in the non-TUI JSON listen host.
 *
 * A chat event may carry inbound image attachments (the gateway's inbound
 * media path). `runJsonListenMode` must forward them to `sendUserMessage` as
 * the third positional argument.
 */

import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import type { DroneImageContent } from 'drone-core';

const { inputLines } = vi.hoisted(() => ({ inputLines: [] as string[] }));

vi.mock('node:readline/promises', () => ({
  createInterface: () => ({
    async *[Symbol.asyncIterator]() {
      for (const line of inputLines) yield line;
    },
    close: () => {},
  }),
}));

import { runJsonListenMode } from '../src/interactive.js';

function makeEngine() {
  const engine = {
    getCapability: <T>(_id: string) => undefined as T | undefined,
    queueSystemReminder: () => {},
    onConversationEvent: () => () => {},
    runConversationEventHooks: async () => {},
    runHooks: async () => {},
  };
  const calls: Array<{ prompt: string; images?: DroneImageContent[] }> = [];
  const conversation = {
    sendUserMessage: async (
      prompt: string,
      _onEvent?: unknown,
      images?: DroneImageContent[]
    ) => {
      calls.push({ prompt, images });
      return 'ok';
    },
  };
  return { engine, conversation, calls };
}

describe('json-listen images forwarding', () => {
  beforeEach(() => {
    inputLines.length = 0;
    vi.spyOn(process.stdout, 'write').mockImplementation(() => true);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  function run(
    engine: ReturnType<typeof makeEngine>['engine'],
    conversation: ReturnType<typeof makeEngine>['conversation']
  ) {
    return runJsonListenMode(
      conversation as unknown as Parameters<typeof runJsonListenMode>[0],
      engine as unknown as Parameters<typeof runJsonListenMode>[1]
    );
  }

  it('forwards images carried on the chat event to sendUserMessage', async () => {
    const images = [{ mimeType: 'image/png', data: 'AAAA' }];
    inputLines.push(JSON.stringify({ type: 'chat', message: 'look', images }));
    const { engine, conversation, calls } = makeEngine();

    await run(engine, conversation);

    expect(calls).toEqual([{ prompt: 'look', images }]);
  });

  it('forwards undefined when the chat event has no images', async () => {
    inputLines.push(JSON.stringify({ type: 'chat', message: 'hi' }));
    const { engine, conversation, calls } = makeEngine();

    await run(engine, conversation);

    expect(calls[0].images).toBeUndefined();
  });
});

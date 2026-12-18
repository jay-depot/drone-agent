import { describe, expect, it } from 'vitest';
import type { DroneStreamDelta } from 'drone-core';
import {
  accumulateOpenAiStream,
  fromOpenAiResponse,
} from '../src/shared/openai-compatible.js';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

function collectDeltas(): {
  onDelta: (delta: DroneStreamDelta) => void;
  deltas: DroneStreamDelta[];
} {
  const deltas: DroneStreamDelta[] = [];
  return { onDelta: delta => deltas.push(delta), deltas };
}

describe('accumulateOpenAiStream', () => {
  it('accumulates content, reasoning, tool calls and usage from SSE chunks', async () => {
    const body = streamOf([
      'data: {"id":"c1","choices":[{"delta":{"reasoning_content":"think "}}]}\n\n',
      'data: {"id":"c1","choices":[{"delta":{"reasoning":"more"}}]}\n\n',
      'data: {"id":"c1","choices":[{"delta":{"content":"Hello "}}]}\n\n',
      'data: {"id":"c1","choices":[{"delta":{"content":"world"}}]}\n\n',
      'data: {"id":"c1","choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_1","function":{"name":"file__read","arguments":"{\\"pa"}}]}}]}\n\n',
      'data: {"id":"c1","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"th\\":\\"a.txt\\"}"}}]}}]}\n\n',
      'data: {"id":"c1","choices":[{"delta":{},"finish_reason":"tool_calls"}]}\n\n',
      'data: {"id":"c1","choices":[],"usage":{"prompt_tokens":11,"completion_tokens":22,"total_tokens":33}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const { onDelta, deltas } = collectDeltas();

    const accumulated = await accumulateOpenAiStream(body, onDelta);
    const response = fromOpenAiResponse(accumulated);

    expect(deltas).toEqual([
      { channel: 'reasoning', text: 'think ' },
      { channel: 'reasoning', text: 'more' },
      { channel: 'content', text: 'Hello ' },
      { channel: 'content', text: 'world' },
    ]);
    expect(response.message).toBe('Hello world');
    expect(response.reasoning).toBe('think more');
    expect(response.toolCalls).toEqual([
      {
        id: 'call_1',
        name: 'file__read',
        arguments: { path: 'a.txt' },
      },
    ]);
    expect(response.usage).toMatchObject({
      promptTokens: 11,
      completionTokens: 22,
      totalTokens: 33,
    });
  });

  it('reads delta.reasoning (OpenRouter) as reasoning', async () => {
    const body = streamOf([
      'data: {"choices":[{"delta":{"reasoning":"why"}}]}\n\n',
      'data: [DONE]\n\n',
    ]);
    const { onDelta, deltas } = collectDeltas();
    const response = fromOpenAiResponse(
      await accumulateOpenAiStream(body, onDelta)
    );
    expect(deltas).toEqual([{ channel: 'reasoning', text: 'why' }]);
    expect(response.reasoning).toBe('why');
  });

  it('keeps usage from the final empty-choices chunk (beancounter regression)', async () => {
    const body = streamOf([
      'data: {"choices":[{"delta":{"content":"hi"}}]}\n\n',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}\n\n',
      'data: {"choices":[],"usage":{"prompt_tokens":5,"completion_tokens":6}}\n\n',
      'data: [DONE]\n\n',
    ]);
    const { onDelta } = collectDeltas();
    const response = fromOpenAiResponse(
      await accumulateOpenAiStream(body, onDelta)
    );
    expect(response.usage).toMatchObject({
      promptTokens: 5,
      completionTokens: 6,
    });
  });

  it('returns partial output on a mid-stream drop without throwing', async () => {
    // The stream ends without [DONE] and with an incomplete final JSON line.
    const body = streamOf([
      'data: {"choices":[{"delta":{"content":"partial"}}]}\n\n',
      'data: {"choices":[{"delta":{"con',
    ]);
    const { onDelta, deltas } = collectDeltas();
    const response = fromOpenAiResponse(
      await accumulateOpenAiStream(body, onDelta)
    );
    expect(deltas).toEqual([{ channel: 'content', text: 'partial' }]);
    expect(response.message).toBe('partial');
  });
});

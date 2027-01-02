import { describe, expect, it } from 'vitest';
import type { DroneStreamDelta } from 'drone-core';
import { accumulateAnthropicStream } from '../src/plugins/anthropic/anthropic-driver.js';
import { fromAnthropicResponse } from '../src/plugins/anthropic/anthropic-adapter.js';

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

describe('accumulateAnthropicStream', () => {
  it('accumulates thinking, text, tool input and usage from SSE events', async () => {
    const body = streamOf([
      'event: message_start\ndata: {"type":"message_start","message":{"usage":{"input_tokens":7,"output_tokens":0}}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"thinking"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"hmm "}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"ok"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":1,"content_block":{"type":"text"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hello "}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"there"}}\n\n',
      'event: content_block_start\ndata: {"type":"content_block_start","index":2,"content_block":{"type":"tool_use","id":"toolu_1","name":"file__read"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"{\\"path\\":"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":2,"delta":{"type":"input_json_delta","partial_json":"\\"a.txt\\"}"}}\n\n',
      'event: message_delta\ndata: {"type":"message_delta","usage":{"output_tokens":9}}\n\n',
    ]);
    const { onDelta, deltas } = collectDeltas();

    const accumulated = await accumulateAnthropicStream(body, onDelta);
    const response = fromAnthropicResponse(accumulated);

    expect(deltas).toEqual([
      { channel: 'reasoning', text: 'hmm ' },
      { channel: 'reasoning', text: 'ok' },
      { channel: 'content', text: 'Hello ' },
      { channel: 'content', text: 'there' },
    ]);
    expect(response.message).toBe('Hello there');
    expect(response.reasoning).toBe('hmm ok');
    expect(response.toolCalls).toEqual([
      { id: 'toolu_1', name: 'file__read', arguments: { path: 'a.txt' } },
    ]);
    expect(response.usage).toMatchObject({
      promptTokens: 7,
      completionTokens: 9,
    });
  });

  it('returns partial output on a mid-stream drop without throwing', async () => {
    const body = streamOf([
      'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"part"}}\n\n',
      'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"ial',
    ]);
    const { onDelta, deltas } = collectDeltas();
    const response = fromAnthropicResponse(
      await accumulateAnthropicStream(body, onDelta)
    );
    expect(deltas).toEqual([{ channel: 'content', text: 'part' }]);
    expect(response.message).toBe('part');
  });
});

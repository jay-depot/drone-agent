import { describe, expect, it } from 'vitest';
import { parseSseStream, type SseEvent } from '../src/shared/sse.js';

function streamOf(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
      controller.close();
    },
  });
}

async function collect(
  stream: ReadableStream<Uint8Array>
): Promise<SseEvent[]> {
  const events: SseEvent[] = [];
  for await (const event of parseSseStream(stream)) events.push(event);
  return events;
}

describe('parseSseStream', () => {
  it('parses data-only events split on \\n\\n', async () => {
    const events = await collect(
      streamOf(['data: one\n\ndata: two\n\n'])
    );
    expect(events).toEqual([{ data: 'one' }, { data: 'two' }]);
  });

  it('parses events split on \\r\\n\\r\\n', async () => {
    const events = await collect(
      streamOf(['data: one\r\n\r\ndata: two\r\n\r\n'])
    );
    expect(events).toEqual([{ data: 'one' }, { data: 'two' }]);
  });

  it('reads the event: field and joins multi-line data with \\n', async () => {
    const events = await collect(
      streamOf(['event: content_block_delta\ndata: line1\ndata: line2\n\n'])
    );
    expect(events).toEqual([
      { event: 'content_block_delta', data: 'line1\nline2' },
    ]);
  });

  it('ignores comments and id lines', async () => {
    const events = await collect(
      streamOf([': keep-alive\nid: 42\ndata: payload\n\n'])
    );
    expect(events).toEqual([{ data: 'payload' }]);
  });

  it('buffers an event split across chunks', async () => {
    const events = await collect(
      streamOf(['data: he', 'llo\n', '\ndata: world\n\n'])
    );
    expect(events).toEqual([{ data: 'hello' }, { data: 'world' }]);
  });

  it('flushes a trailing event without a terminator', async () => {
    const events = await collect(streamOf(['data: tail']));
    expect(events).toEqual([{ data: 'tail' }]);
  });
});

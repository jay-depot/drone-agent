export type SseEvent = { event?: string; data: string };

type Boundary = { start: number; end: number };

function findBoundary(buffer: string): Boundary | -1 {
  const lf = buffer.indexOf('\n\n');
  const crlf = buffer.indexOf('\r\n\r\n');
  if (lf === -1 && crlf === -1) return -1;
  if (lf === -1) return { start: crlf, end: crlf + 4 };
  if (crlf === -1) return { start: lf, end: lf + 2 };
  return lf < crlf
    ? { start: lf, end: lf + 2 }
    : { start: crlf, end: crlf + 4 };
}

function parseSseBlock(block: string): SseEvent | null {
  if (!block.trim()) return null;
  let event: string | undefined;
  const dataLines: string[] = [];
  for (const rawLine of block.split(/\r?\n/)) {
    if (rawLine.startsWith(':')) continue;
    const line = rawLine;
    if (line.startsWith('event:')) {
      event = line.slice('event:'.length).trimStart();
      continue;
    }
    if (line.startsWith('data:')) {
      dataLines.push(line.slice('data:'.length).trimStart());
      continue;
    }
  }
  if (dataLines.length === 0 && event === undefined) return null;
  return event === undefined
    ? { data: dataLines.join('\n') }
    : { event, data: dataLines.join('\n') };
}

/**
 * Parse an SSE byte stream into events. Handles `\n\n` and `\r\n\r\n` block
 * splits, joins multi-line `data:` fields with `\n`, and ignores comments
 * (leading `:`) and `id:` lines.
 */
export async function* parseSseStream(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<SseEvent> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let boundary = findBoundary(buffer);
      while (boundary !== -1) {
        const block = buffer.slice(0, boundary.start);
        buffer = buffer.slice(boundary.end);
        const event = parseSseBlock(block);
        if (event) yield event;
        boundary = findBoundary(buffer);
      }
    }
    const last = parseSseBlock(buffer);
    if (last) yield last;
  } finally {
    reader.releaseLock();
  }
}

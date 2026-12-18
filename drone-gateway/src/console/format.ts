import { DEFAULT_MAX_CHUNK_CHARS } from '../split-message.js';

export function formatJson(value: unknown): string {
  return '```json\n' + JSON.stringify(value, null, 2) + '\n```';
}

function overrunTail(offset: number, total: number, limit: number): string {
  if (limit === 0) {
    return `… ${total} more (Overrun. limit 0. use --limit/--offset)`;
  }
  if (offset > total) {
    return `… ${total} more (Overrun. ${offset} > ${total}. use --limit/--offset)`;
  }
  return `… ${total} more (Overrun. ${offset} >= ${total}. use --limit/--offset)`;
}

export function truncationTail(
  shown: number,
  total: number,
  offset: number,
  limit: number
): string {
  if (shown === 0 && total > 0) return overrunTail(offset, total, limit);
  if (shown >= total) return '';
  return `… ${total - shown} more (showing ${offset + 1} to ${offset + shown} of ${total}; use --limit/--offset)`;
}

export function formatList(
  lines: string[],
  total: number,
  offset: number,
  limit: number
): string {
  const body = lines.length > 0 ? lines.join('\n') : '(none)';
  const tail = truncationTail(lines.length, total, offset, limit);
  return tail ? `${body}\n${tail}` : body;
}

export function enforceReplyBudget(text: string): string {
  if (text.length <= DEFAULT_MAX_CHUNK_CHARS) return text;
  const size = text.length.toLocaleString('en-US');
  const limit = DEFAULT_MAX_CHUNK_CHARS.toLocaleString('en-US');
  return `Reply too large (${size} chars; limit ${limit}). Narrow with --limit/--status, or use the drone-swarm CLI for bulk export.`;
}

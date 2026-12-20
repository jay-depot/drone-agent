import type { DroneSessionMessage, DroneSessionTurn } from 'drone-core';

/**
 * Return the oldest non-summary turns in chronological order, up to `count`,
 * skipping any summary turns. Returns fewer than `count` when there are not
 * enough non-summary turns. Pure — does not mutate `turns`.
 */
export function getOldestNonSummaryTurns(
  turns: DroneSessionTurn[],
  count: number
): DroneSessionTurn[] {
  if (count <= 0) {
    return [];
  }

  const oldest: DroneSessionTurn[] = [];
  for (const turn of turns) {
    if (oldest.length >= count) {
      break;
    }
    if (turn.kind === 'summary') {
      continue;
    }
    oldest.push(turn);
  }
  return oldest;
}

/**
 * Flatten turns into the message array for an outgoing LLM request, coalescing
 * the leading run of summary turns into ONE user message.
 *
 * Summaries are stored as separate head turns so the chronological-block
 * invariant and the self-purge keep working, and they are stored as `user`
 * messages because compaction output must not occupy the instruction channel.
 * That combination would otherwise put N+1 consecutive user messages at the
 * head of every request after N compactions. Coalescing here keeps the wire
 * shape clean without changing what is stored.
 *
 * Pure — does not mutate `turns`.
 */
export function buildRequestMessages(
  turns: DroneSessionTurn[]
): DroneSessionMessage[] {
  let head = 0;
  while (head < turns.length && turns[head].kind === 'summary') {
    head++;
  }

  // Zero or one summary turn: nothing to coalesce.
  if (head <= 1) {
    return turns.flatMap(turn => turn.messages);
  }

  const summaryParts: string[] = [];
  for (let i = 0; i < head; i++) {
    for (const message of turns[i].messages) {
      if (message.content.length > 0) {
        summaryParts.push(message.content);
      }
    }
  }

  const rest = turns.slice(head).flatMap(turn => turn.messages);
  if (summaryParts.length === 0) {
    return rest;
  }
  return [{ role: 'user', content: summaryParts.join('\n\n') }, ...rest];
}

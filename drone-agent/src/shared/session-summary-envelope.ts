/**
 * `<session-summary>` envelope for compaction output.
 *
 * A compaction summary is the agent's own lossy recollection of conversation it
 * has already dropped. It must therefore travel in the LOWEST-authority channel
 * (a user message) and announce its provenance explicitly — never in a system
 * message, where it would be indistinguishable from an instruction the operator
 * actually issued.
 *
 * This mirrors `system-reminder-envelope.ts` deliberately: one envelope idiom in
 * this codebase, not two.
 */

export const SESSION_SUMMARY_OPEN = '<session-summary';
export const SESSION_SUMMARY_CLOSE = '</session-summary>';

export type SessionSummaryEnvelopeInput = {
  /** The summary body produced by the summarizer model. */
  summary: string;
  /** Number of conversation turns folded into this summary. */
  turns?: number;
  /** ISO-8601 timestamp of when the summary was produced. */
  summarizedAt?: string;
};

/**
 * Wrap a compaction summary in a `<session-summary>` envelope.
 *
 * Attributes are omitted when undefined so an older or extension-produced
 * summary degrades to a bare tag rather than emitting `turns="undefined"`.
 */
export function wrapSessionSummaryContent(
  input: SessionSummaryEnvelopeInput
): string {
  const attrs: string[] = [];
  if (input.turns !== undefined) {
    attrs.push(`turns="${input.turns}"`);
  }
  if (input.summarizedAt !== undefined) {
    attrs.push(`summarized-at="${input.summarizedAt}"`);
  }
  const openTag =
    attrs.length > 0
      ? `${SESSION_SUMMARY_OPEN} ${attrs.join(' ')}>`
      : `${SESSION_SUMMARY_OPEN}>`;
  return `${openTag}\n\n${input.summary.trim()}\n\n${SESSION_SUMMARY_CLOSE}`;
}

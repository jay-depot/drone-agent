import { estimateTextTokens } from 'drone-core';

/**
 * Resolve a token budget as a percentage of the context window. A percentage
 * of 0 or less disables the cap and returns 0.
 */
export function resolveTokenBudget(
  contextWindowTokens: number,
  percent: number
): number {
  if (percent <= 0) return 0;
  return Math.max(1, Math.floor(contextWindowTokens * (percent / 100)));
}

/**
 * Resolve the per-result token budget from a session config. This is the one
 * rule the conversation loop and the bypass append paths share.
 */
export function resolveToolResultBudget(session: {
  contextWindowTokens: number;
  maxToolResultTokensPercent?: number;
}): number {
  return resolveTokenBudget(
    session.contextWindowTokens,
    session.maxToolResultTokensPercent ?? 15
  );
}

/**
 * Cap one tool-result string to a token budget. Add a note with the original
 * size. Return the string unchanged when the budget is 0 or the string is
 * small enough.
 */
export function capToolResultContent(
  content: string,
  maxTokens: number
): string {
  if (maxTokens <= 0) return content;
  const estimatedTokens = estimateTextTokens(content);
  if (estimatedTokens <= maxTokens) return content;
  const maxChars = maxTokens * 4;
  const truncated = content.slice(0, maxChars);
  return `${truncated}\n\n[Output truncated at ~${maxTokens} tokens. Full output was ~${estimatedTokens} tokens. For file__read and similar tools, request a smaller window. For exec__run, if you need the full output, consider piping the output of the command into a temp file and reading that.]`;
}

import { estimateTextTokens } from 'drone-core';
import { capToolResultContent } from './cap-tool-result.js';

export const OMITTED_TOOL_RESULT_MARKER =
  '[Result omitted: the tool-result budget for this batch was exceeded. ' +
  'Ask for a smaller result.]';

/**
 * Cap a batch of results to a total token budget. Walk the results in
 * document order. Cap each result to the remaining budget. Replace each
 * result past the budget with an omission marker. Return the number of
 * omitted results.
 */
export function applyBatchBudget(
  results: Array<{ content: string }>,
  budgetTokens: number
): number {
  if (budgetTokens <= 0) return 0;
  let remaining = budgetTokens;
  let omitted = 0;
  for (const result of results) {
    const tokens = estimateTextTokens(result.content);
    if (tokens <= remaining) {
      remaining -= tokens;
      continue;
    }
    if (remaining > 0) {
      result.content = capToolResultContent(result.content, remaining);
      remaining = 0;
      continue;
    }
    result.content = OMITTED_TOOL_RESULT_MARKER;
    omitted += 1;
  }
  return omitted;
}

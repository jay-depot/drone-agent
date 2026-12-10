/**
 * Shared formatting helpers for the TUI.
 *
 * Single source of truth for the helpers that were previously duplicated
 * across `app.tsx`, `diff-format.ts`, `ToolCallProgress.tsx`, and
 * `GitDiffBlock.tsx`. The tail components (`ToolCallProgress`, `GitDiffBlock`)
 * and the App commit flow all import from here so there is exactly one
 * implementation of each.
 */

/** Maximum chars rendered in a tool argument or result preview. */
export const PREVIEW_MAX = 200;

/** Flatten whitespace and trim, truncating to `max` chars with an ellipsis. */
export function preview(text: string, max = PREVIEW_MAX): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max)}…` : flat;
}

/** Parse a JSON string into a non-array object, or undefined on failure. */
export function tryParseJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/** Keep the first `head` lines. Add a marker line when lines are dropped. */
export function summarizeLines(
  lines: string[],
  head: number
): { lines: string[]; omitted: number } {
  if (lines.length <= head) return { lines, omitted: 0 };
  const omitted = lines.length - head;
  return {
    lines: [...lines.slice(0, head), `… (${omitted} more lines)`],
    omitted,
  };
}

/** Cap a multi-line string to `maxLines`. Return the input when it fits. */
export function summarizeText(text: string, maxLines: number): string {
  const { lines, omitted } = summarizeLines(text.split('\n'), maxLines);
  return omitted > 0 ? lines.join('\n') : text;
}

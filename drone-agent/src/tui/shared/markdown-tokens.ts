/**
 * Pure helpers for rendering markdown block tokens as text.
 *
 * This module has no React and no Ink imports, so it is unit-testable
 * on its own.
 */

/** Minimum column width for a markdown table, in characters. */
const MIN_COLUMN_WIDTH = 3;

/** Collect the plain text of a token list. Drop all markdown markers. */
export function plainTextOfTokens(tokens: unknown): string {
  if (!Array.isArray(tokens)) return '';
  let out = '';
  for (const token of tokens) {
    if (token === null || typeof token !== 'object') continue;
    const node = token as { tokens?: unknown; text?: unknown };
    if (Array.isArray(node.tokens)) {
      out += plainTextOfTokens(node.tokens);
    } else if (typeof node.text === 'string') {
      out += node.text;
    }
  }
  return out;
}

/**
 * Column widths for a table. A width is the longest cell in its column,
 * with a floor of MIN_COLUMN_WIDTH so the dash rule looks like a rule.
 */
export function tableColumnWidths(
  header: readonly string[],
  rows: readonly (readonly string[])[]
): number[] {
  const widths: number[] = [];
  for (let i = 0; i < header.length; i += 1) {
    let width = header[i].length;
    for (const row of rows) {
      const cell = row[i] ?? '';
      if (cell.length > width) width = cell.length;
    }
    widths.push(Math.max(width, MIN_COLUMN_WIDTH));
  }
  return widths;
}

/** The dash rule that sits under the header row. */
export function renderSeparatorRow(widths: readonly number[]): string {
  return `| ${widths.map(w => '-'.repeat(w)).join(' | ')} |`;
}

/** Left and right padding for one cell. */
export function cellPadding(
  visibleLength: number,
  width: number,
  align: string | null
): { left: string; right: string } {
  const deficit = Math.max(0, width - visibleLength);
  if (align === 'right') return { left: ' '.repeat(deficit), right: '' };
  if (align === 'center') {
    const left = Math.floor(deficit / 2);
    return { left: ' '.repeat(left), right: ' '.repeat(deficit - left) };
  }
  return { left: '', right: ' '.repeat(deficit) };
}

/**
 * The text to show for a block token that the renderer does not handle.
 * Return null only when the token carries no source text.
 */
export function unknownTokenFallback(token: unknown): string | null {
  if (token === null || typeof token !== 'object') return null;
  const raw = (token as { raw?: unknown }).raw;
  if (typeof raw !== 'string') return null;
  return raw.trim().length > 0 ? raw : null;
}

---
key: plan-tui-markdown-table-rendering
tags:
  - plan
  - tui
  - markdown
  - rendering
  - bug-fix
  - tables
created: 2026-12-31T22:35:18.349Z
updated: 2026-12-31T22:46:32.797Z
---

# Plan — Render Markdown tables in the TUI chat log

STATUS: ready for execution. Branch `fix/tui-markdown-tables`. Next ADR number: 339.

## Summary

The TUI drops markdown tables. The agent prints a table; the user sees nothing. This plan makes the TUI render GFM pipe tables, and stops any unknown block token from vanishing silently.

## Root cause (measured)

- File: `drone-agent/src/tui/components/Markdown.tsx`, function `renderToken`.
- The `switch` has cases for heading, paragraph, blockquote, list, code, hr, html, space. There is NO `table` case.
- `marked@18.0.5` (`drone-agent/package.json:60`) parses a GFM table into `Tokens.Table`: `{ type:'table', raw, align: ('center'|'left'|'right'|null)[], header: TableCell[], rows: TableCell[][] }`. `Tokens.TableCell` = `{ text, tokens, header, align }`.
- The table token has NO `text` field. The `default` branch needs `token.text`, so it returns `null`. The table vanishes with no warning.
- Both `ChatLog.tsx` (scrollback) and `AssistantMessageBlock.tsx` (tail) render through this one component.
- GFM is on by default in marked (`gfm: true`). No lexer option change is needed.
- The coordinator web UI already renders tables (`drone-coordinator-ui/src/components/markdown.tsx`). The TUI is the only gap.

## Locked decisions

1. Table style is PIPES (`| a | b |`), with a dash rule under the header. Chosen for copy-pasteability.
2. Wide tables are NOT truncated. Natural column widths; an over-wide table wraps. No cell text is dropped.
3. Scope = tables PLUS a fallback for unknown block tokens (render the token's `raw` source text). No unknown token may vanish silently.
4. One shared fix in `Markdown.tsx` (fixes tail and scrollback together).
5. Pure helpers live in a new module `drone-agent/src/tui/shared/markdown-tokens.ts` (matches the repo's `src/tui/shared/` pattern: format.ts, syntax-highlight.ts, visual-text-model.ts).
6. Cell contents render through the existing `renderInlineToken`, so bold and inline code keep working inside a cell.
7. Honour `marked`'s per-column `align`.
8. No coordinator-UI change.
9. An ADR is required (precedent: ADR 163, ADR 172). Number 339.

## Files

New:

- `drone-agent/src/tui/shared/markdown-tokens.ts`
- `drone-agent/test/markdown-tokens.test.ts`
- `docs/adr/339-tui-markdown-tables-and-unknown-token-fallback.md`

Changed:

- `drone-agent/src/tui/components/Markdown.tsx`
- `drone-agent/test/Markdown.test.tsx`
- `docs/adr/index.md` (add one row, at the TOP of the table — rows are newest-first)
- `/home/unleet/Obsidian/drone-agent-project/decisions/339-tui-markdown-tables-and-unknown-token-fallback.md` (pointer stub) + that vault's `index.md` and `log.md`

## Steps

### Step 0 — Branch (coder)

`git checkout -b fix/tui-markdown-tables`. Do not commit to main.

### Step 1 — Create `drone-agent/src/tui/shared/markdown-tokens.ts` (coder)

```ts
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
```

### Step 2 — `drone-agent/test/markdown-tokens.test.ts` (tester)

```ts
import { describe, expect, it } from 'vitest';
import {
  cellPadding,
  plainTextOfTokens,
  renderSeparatorRow,
  tableColumnWidths,
  unknownTokenFallback,
} from '../src/tui/shared/markdown-tokens.js';

describe('markdown-tokens', () => {
  describe('plainTextOfTokens', () => {
    it('joins nested text tokens', () => {
      const tokens = [
        { type: 'text', text: 'hello ' },
        {
          type: 'strong',
          text: 'bold',
          tokens: [{ type: 'text', text: 'bold' }],
        },
      ];
      expect(plainTextOfTokens(tokens)).toBe('hello bold');
    });

    it('returns an empty string for a non-array input', () => {
      expect(plainTextOfTokens(undefined)).toBe('');
    });
  });

  describe('tableColumnWidths', () => {
    it('uses the longest cell and enforces the minimum width', () => {
      expect(tableColumnWidths(['a', 'name'], [['bb', 'x']])).toEqual([3, 4]);
    });
  });

  describe('renderSeparatorRow', () => {
    it('builds a pipe row of dashes', () => {
      expect(renderSeparatorRow([3, 4])).toBe('| --- | ---- |');
    });
  });

  describe('cellPadding', () => {
    it('pads on the right for the default alignment', () => {
      expect(cellPadding(2, 5, null)).toEqual({ left: '', right: '   ' });
    });

    it('pads on the left for right alignment', () => {
      expect(cellPadding(2, 5, 'right')).toEqual({ left: '   ', right: '' });
    });

    it('splits the padding for center alignment', () => {
      expect(cellPadding(2, 5, 'center')).toEqual({ left: ' ', right: '  ' });
    });
  });

  describe('unknownTokenFallback', () => {
    it('returns the raw text of an unknown token', () => {
      expect(unknownTokenFallback({ type: 'mystery', raw: 'KEEP ME' })).toBe(
        'KEEP ME'
      );
    });

    it('returns null for an empty raw value', () => {
      expect(unknownTokenFallback({ type: 'mystery', raw: '   ' })).toBeNull();
    });

    it('returns null for a non-object token', () => {
      expect(unknownTokenFallback(null)).toBeNull();
    });
  });
});
```

Run: `pnpm --filter drone-agent test markdown-tokens`.

### Step 3 — Edit `Markdown.tsx` (coder). Depends on Step 1.

3a. Module doc comment: add tables to the supported list:
` * - Headers, blockquotes, lists, horizontal rules, tables`

3b. Import next to the syntax-highlight import:

```ts
import {
  cellPadding,
  plainTextOfTokens,
  renderSeparatorRow,
  tableColumnWidths,
  unknownTokenFallback,
} from '../shared/markdown-tokens.js';
```

3c. Add to `renderToken`, after the `list` case:

```ts
    case 'table':
      return renderTable(token as Tokens.Table, color, codeBackground, keyPrefix);

    case 'def':
      // A link reference definition. Link tokens already carry the href,
      // so this token is metadata and must not print.
      return null;
```

3d. Replace the `default` branch of `renderToken`.

Old:

```ts
    default:
      // For any unmatched token, try to render as text
      if ('text' in token && token.text) {
        return <Text color={textColor}>{token.text}</Text>;
      }
      return null;
```

New:

```ts
    default: {
      // An unknown block token. Show its source text, so that no content
      // can vanish without a trace.
      const fallback = unknownTokenFallback(token);
      if (fallback !== null) {
        return <Text color={textColor}>{fallback}</Text>;
      }
      return null;
    }
```

3e. Add after `renderListItemContent`:

```tsx
/** Normalised plain text of one table cell. Used for width and padding. */
function cellText(cell: Tokens.TableCell): string {
  return (plainTextOfTokens(cell.tokens) || cell.text || '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Render one table row as a flat list of Ink children. */
function renderTableRow(
  cells: Tokens.TableCell[],
  widths: number[],
  aligns: Array<'center' | 'left' | 'right' | null>,
  color: string,
  codeBackground: string,
  keyPrefix: string
): ReactNode[] {
  const out: ReactNode[] = ['| '];
  for (let i = 0; i < widths.length; i += 1) {
    if (i > 0) out.push(' | ');
    const cell = cells[i];
    const visible = cell ? cellText(cell) : '';
    const { left, right } = cellPadding(
      visible.length,
      widths[i],
      aligns[i] ?? null
    );
    out.push(left);
    const tokens = cell?.tokens ?? [];
    if (tokens.length > 0) {
      out.push(
        ...tokens.flatMap((t, ti) =>
          renderInlineToken(
            t,
            color,
            codeBackground,
            `${keyPrefix}-c${i}-${ti}`
          )
        )
      );
    } else {
      out.push(visible);
    }
    out.push(right);
  }
  out.push(' |');
  return out;
}

/**
 * Render a GFM pipe table.
 *
 * The column widths come from the plain text of every cell. A table that
 * is wider than the terminal wraps; no cell text is cut.
 */
function renderTable(
  token: Tokens.Table,
  color: string,
  codeBackground: string,
  keyPrefix: string
): ReactNode {
  const headerCells = token.header ?? [];
  const rows = token.rows ?? [];
  const widths = tableColumnWidths(
    headerCells.map(cellText),
    rows.map(row => row.map(cellText))
  );
  const aligns = token.align ?? [];

  return (
    <Box flexDirection="column">
      <Text color={color}>
        {renderTableRow(
          headerCells,
          widths,
          aligns,
          color,
          codeBackground,
          `${keyPrefix}-h`
        )}
      </Text>
      <Text color={color}>{renderSeparatorRow(widths)}</Text>
      {rows.map((row, index) => (
        <Text key={`${keyPrefix}-r-${index}`} color={color}>
          {renderTableRow(
            row,
            widths,
            aligns,
            color,
            codeBackground,
            `${keyPrefix}-r-${index}`
          )}
        </Text>
      ))}
    </Box>
  );
}
```

A row with fewer cells than the header renders the missing cells as empty, so every row is rectangular.

### Step 4 — Component tests (tester). Depends on Step 3.

Add to `drone-agent/test/Markdown.test.tsx`. Use the existing `waitUntilFrame` helper. Never use a fixed `setTimeout` barrier.

```tsx
describe('tables (GFM pipe tables)', () => {
  it('renders the header, the rows and the dash rule', async () => {
    const md = [
      '| Name | Value |',
      '| --- | --- |',
      '| alpha | 1 |',
      '| beta | 2 |',
    ].join('\n');

    const inst = render(<Markdown>{md}</Markdown>);
    instance = inst;
    const frame = await waitUntilFrame(inst, f => f.includes('alpha'));

    expect(frame).toContain('Name');
    expect(frame).toContain('Value');
    expect(frame).toContain('alpha');
    expect(frame).toContain('beta');
    expect(frame).toContain('| ---');
  });

  it('keeps bold and inline code inside a cell', async () => {
    const md = [
      '| Key | Note |',
      '| --- | --- |',
      '| a | **bold** `code` |',
    ].join('\n');

    const inst = render(<Markdown>{md}</Markdown>);
    instance = inst;
    const frame = await waitUntilFrame(inst, f => f.includes('bold'));

    expect(frame).toContain('bold');
    expect(frame).toContain('code');
  });

  it('right-aligns a column that asks for it', async () => {
    const md = ['| Item | Qty |', '| --- | ---: |', '| a | 7 |'].join('\n');

    const inst = render(<Markdown>{md}</Markdown>);
    instance = inst;
    const frame = await waitUntilFrame(inst, f => f.includes('Qty'));

    expect(frame).toMatch(/\| +7 \|/);
  });
});
```

### Step 5 — Prove the test measures the defect (tester). Depends on Step 4.

1. Comment out the `case 'table':` branch.
2. `pnpm --filter drone-agent test Markdown` -> the three table tests MUST fail.
3. Restore the branch.
4. Re-run -> they pass.
   If they pass without the branch, the test is wrong. Fix the test first.

### Step 6 — ADR (coder). Depends on Step 3.

Create `docs/adr/339-tui-markdown-tables-and-unknown-token-fallback.md`:

```markdown
# 339 — TUI markdown tables and the unknown-token fallback

**Status**: Implemented (<date>, branch `fix/tui-markdown-tables`)

## Context

The TUI renders all assistant text through `drone-agent/src/tui/components/Markdown.tsx`.
The component parses markdown with `marked`, then walks the tokens in `renderToken()`.

The `switch` had no `table` case. `marked` parses a GFM table into a
`Tokens.Table`, which carries `header`, `rows`, `align` and `raw`, and no
`text`. The `default` branch needed `token.text`, so it returned `null`. The
table was dropped with no warning, in the live tail region and in the
committed scrollback.

The same shape hid other tokens. Any block token without a `text` field
vanished in silence.

## Decision

1. Render GFM pipe tables. Use the natural column widths. Do not truncate a
   cell. A table that is wider than the terminal wraps.
2. Honour `marked`'s per-column alignment.
3. Render cell contents through the existing `renderInlineToken`, so bold and
   inline code keep working inside a cell.
4. Make the `default` branch render the `raw` source text of an unknown block
   token. No unknown token can vanish in silence.
5. Drop the `def` token on purpose. A link reference definition is metadata,
   and the link token already carries the href.
6. Keep the pure layout helpers in `drone-agent/src/tui/shared/markdown-tokens.ts`.

## Consequences

- A markdown table in agent output is visible and copy-pasteable.
- An over-wide table wraps. It is not cut.
- An unknown block token now prints its source text. This can add noise if a
  future `marked` version adds a token type. The noise is honest, and it is
  visible, so it can be fixed.
- The coordinator web UI already rendered tables. The TUI was the only gap.
- A table inside a blockquote or a list item is still not rendered as a table.
  `renderBlockquote` uses raw text, and `renderListItemContent` dispatches
  inline tokens only. This is a known limit, and it is out of scope here.
```

Add one row at the TOP of the table in `docs/adr/index.md`:

```markdown
| [339-tui-markdown-tables-and-unknown-token-fallback](339-tui-markdown-tables-and-unknown-token-fallback.md) | TUI renders GFM pipe tables; unknown block tokens fall back to their raw text. |
```

### Step 7 — Project wiki sync (coder). Depends on Step 6.

1. Create `/home/unleet/Obsidian/drone-agent-project/decisions/339-tui-markdown-tables-and-unknown-token-fallback.md` as a pointer stub to the ADR.
2. Add the page to that vault's `index.md`.
3. Add one line to that vault's `log.md`.
   If the vault is absent, skip and say so in the final report.

### Step 8 — Gates (tester). Depends on Steps 1–7.

Run from the repo root, in order:

```sh
pnpm run typecheck
pnpm -r run build
pnpm run lint
pnpm run test
```

Also: every changed file must show zero LSP errors.

WARNING: `pnpm run lint` runs Prettier repo-wide and can reformat untouched files. Re-read every file before editing it again after a lint run. Do not fight the formatter.

NOTE: build and vitest do NOT type-check test files. If `tsconfig.test.json` exists, also run `npx tsc -p tsconfig.test.json`.

### Step 9 — Check against the validation criteria (tester). Depends on Step 8. LAST STEP.

Report each criterion as pass or fail with evidence. Do not report done until all pass.

## Validation criteria

1. LSP clean: every changed file, zero errors and zero warnings.
2. `pnpm run typecheck` exits 0.
3. `pnpm -r run build` exits 0.
4. `pnpm run lint` exits 0.
5. `pnpm run test` exits 0, including the new tests.
6. The regression test measures the defect: with `case 'table':` removed the three table tests fail; with it present they pass (Step 5 evidence).
7. Manual TUI check: a table in agent output shows header, rows, pipes and dash rule; no cell text missing.
8. No regression in the pre-existing `Markdown.test.tsx` tests.
9. `docs/adr/339-...md` exists and `docs/adr/index.md` holds its row.
10. Work committed on a named branch; `.drone-agent` contents committed too; nothing left uncommitted on a feature branch.

## Out of scope (record, do not build)

1. Inline images (`renderInlineToken` has no `image` case; renders empty).
2. Tables inside a blockquote or a list item.
3. Cell truncation (decision 2 is deliberate).
4. The `html` token is still dropped on purpose.

## Follow-up after the fix

Log an insight: the AI prints tables, and the TUI never showed them. This is a "the tool cannot do what the prompt assumes" gap. Name the instrument that would have caught it sooner.

## Execution summary (2026-12-31, branch `fix/tui-markdown-tables`)

STATUS: DONE. All 9 steps executed; all 10 validation criteria pass.

### What shipped

- New `drone-agent/src/tui/shared/markdown-tokens.ts` (pure helpers: `plainTextOfTokens`, `tableColumnWidths`, `renderSeparatorRow`, `cellPadding`, `unknownTokenFallback`).
- `drone-agent/src/tui/components/Markdown.tsx`: added a `table` case (renders GFM pipe tables with natural widths, per-column alignment, cells through `renderInlineToken`), a `def` case (drops the link-reference-definition token on purpose), and replaced the `default` branch so an unknown block token prints its `raw` text instead of vanishing.
- New `drone-agent/test/markdown-tokens.test.ts` (10 unit tests) and a `tables (GFM pipe tables)` block in `drone-agent/test/Markdown.test.tsx` (3 tests).
- New `docs/adr/339-tui-markdown-tables-and-unknown-token-fallback.md` + a row at the top of `docs/adr/index.md`.
- Vault sync: pointer stub `decisions/339-...md`, `decisions/index.md` (row + count 338→339), `index.md` (count + latest link), `log.md` (one entry).

### Step 5 — the plan's test did NOT measure the defect (corrected)

The plan's Step 4 component assertions (substring checks for `Name`, `alpha`, `| ---`, `bold`, `code`, and a `/\| +7 \|/` regex) **passed with `case 'table':` commented out**. Cause: the new `default`-branch raw fallback emits the table's source text, which contains every asserted substring, so the tests could not tell renderer from fallback. This is exactly the failure mode the plan's own Step 5 was written to catch — and it caught it.

Correction: the three assertions were tightened to **renderer-only output** that a raw passthrough cannot produce — the width-derived dash rule (`| ----- | ----- |`, and `not` the source's `| --- | --- |`), inline SGR (`ESC[1mbold`, `ESC[100mcode`), and right-alignment padding (`|   7 |` plus `not` the source's `---:` marker). With the tightened tests: 3 fail with `case 'table':` removed, 3 pass with it restored. Proven.

### Validation evidence

1. LSP clean — all four changed source/test files report zero diagnostics.
2. `pnpm run typecheck` exits 0 (includes `tsc -p tsconfig.test.json`).
3. `pnpm -r run build` exits 0.
4. `pnpm run lint` exits 0.
5. `pnpm run test` exits 0 — 5608 passed / 19 skipped / 0 failed (441 files passed, 5 skipped).
6. Regression test measures the defect — proven by revert (3 fail without the `table` case, 3 pass with it).
7. Manual render (throwaway harness, since removed) showed header, width-derived dash rule, all rows, bold + inline code SGR, right-aligned column, no cell text missing.
8. No regression in the pre-existing `Markdown.test.tsx` tests (23 tests in the file pass).
9. `docs/adr/339-...md` exists; `docs/adr/index.md` carries its row at the top.
10. Work committed on branch `fix/tui-markdown-tables`; `.drone-agent` contents committed too.

### Notes for a future reader

- The out-of-scope list is unchanged and still accurate: inline images, tables inside a blockquote or a list item, cell truncation, the `html` token.
- `pnpm run lint` ran prettier repo-wide and reformatted the embedded code samples inside this plan file plus a trailing newline on `.drone-agent/insights/project/drone-agent.json`; both were committed with the memory update.
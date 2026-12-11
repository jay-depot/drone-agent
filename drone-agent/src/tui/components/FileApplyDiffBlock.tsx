import { Text } from 'ink';
import type { ReactNode } from 'react';
import type { DroneColorScheme } from '../theme.js';
import type { ToolRenderState } from 'drone-core';
import { summarizeText, tryParseJson } from '../shared/format.js';

/** Maximum diff line rows rendered in the tail block. */
const MAX_DIFF_LINES = 30;

type DiffLineKind = ' ' | '-' | '+';

interface DiffLine {
  kind: DiffLineKind;
  /** Old-file line number for context/removal lines, new-file for additions. */
  lineNumber: number;
  content: string;
}

interface DiffHunk {
  /** Raw `@@ ... @@` header, or '' for a headerless (single-hunk) patch. */
  header: string;
  lines: DiffLine[];
}

/**
 * Matches a standard unified-diff hunk header and captures the old-file and
 * new-file start line numbers (`@@ -<old>[,<count>] +<new>[,<count>] @@`).
 */
const HUNK_HEADER_RE = /^@@[ ]+-(\d+)(?:,\d+)?[ ]+\+(\d+)(?:,\d+)?[ ]+@@/;

/**
 * Parse the unified diff supplied to `file__apply_diff` into hunks carrying
 * resolved line numbers.
 *
 * The snippet is rendered from the tool's `patch` argument (a standard unified
 * diff, whose `@@` headers carry real line numbers), not from the result's
 * `diff` field: the result diff is produced by `renderDiffV2`, whose header is
 * `@@ <anchor> @@ -<oldCount> +<newCount> (fuzz: N)` — it carries counts, not
 * line numbers. On the success path every hunk applied, so the two agree on
 * the changed lines.
 *
 * Line numbers advance per prefix: context (` `) and removal (`-`) consume the
 * old-file counter, additions (`+`) consume the new-file counter. A
 * `\ No newline at end of file` marker and `---`/`+++` file headers are
 * skipped. A patch with no `@@` header is rendered as one synthetic hunk whose
 * numbering starts at 1.
 */
function parseDiff(diff: string): DiffHunk[] {
  const hunks: DiffHunk[] = [];
  let current: DiffHunk | null = null;
  let oldLine = 1;
  let newLine = 1;

  for (const raw of diff.split('\n')) {
    if (raw.startsWith('@@')) {
      const match = raw.match(HUNK_HEADER_RE);
      current = { header: raw, lines: [] };
      hunks.push(current);
      oldLine = match ? parseInt(match[1], 10) : 1;
      newLine = match ? parseInt(match[2], 10) : 1;
      continue;
    }

    if (!current) {
      if (raw.startsWith('---') || raw.startsWith('+++')) continue;
      if (raw.startsWith('\\') || raw.length === 0) continue;
      current = { header: '', lines: [] };
      hunks.push(current);
    }

    if (raw.startsWith('\\') || raw.length === 0) continue;

    const prefix = raw[0];
    const content = raw.slice(1);
    if (prefix === '-') {
      current.lines.push({ kind: '-', lineNumber: oldLine, content });
      oldLine++;
    } else if (prefix === '+') {
      current.lines.push({ kind: '+', lineNumber: newLine, content });
      newLine++;
    } else if (prefix === ' ') {
      current.lines.push({ kind: ' ', lineNumber: oldLine, content });
      oldLine++;
      newLine++;
    }
  }

  return hunks;
}

function gutterWidth(hunks: DiffHunk[]): number {
  let max = 1;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      max = Math.max(max, line.lineNumber);
    }
  }
  return String(max).length;
}

function lineColor(
  kind: DiffLineKind,
  scheme: DroneColorScheme
): string | undefined {
  if (kind === '+') return scheme.success;
  if (kind === '-') return scheme.error;
  return undefined;
}

export function FileApplyDiffBlock({
  state,
}: {
  state: ToolRenderState;
}): ReactNode {
  const scheme = state.scheme as DroneColorScheme;

  if (state.status === 'running') {
    const path =
      typeof state.arguments.path === 'string' ? state.arguments.path : '';
    return (
      <Text color={scheme.toolCall} wrap="wrap">
        {`… file__apply_diff ${path}`}
      </Text>
    );
  }

  if (state.status === 'error') {
    return (
      <Text color={scheme.error} wrap="wrap">
        {`✗ ${state.name}: ${state.result ?? ''}`}
      </Text>
    );
  }

  const result = state.result ?? '';
  const parsed = tryParseJson(result);
  if (!parsed) {
    return (
      <Text color={scheme.toolResult} wrap="wrap">
        {`✓ ${summarizeText(result, MAX_DIFF_LINES)}`}
      </Text>
    );
  }

  const path = typeof parsed.path === 'string' ? parsed.path : '';
  const summary = parsed.summary as
    { additions?: number; deletions?: number; hunks?: number } | undefined;
  const additions = summary?.additions ?? 0;
  const deletions = summary?.deletions ?? 0;
  const hunks = summary?.hunks ?? 0;

  const diffSource =
    typeof state.arguments.patch === 'string'
      ? state.arguments.patch
      : typeof parsed.diff === 'string'
        ? parsed.diff
        : '';
  const diffHunks = parseDiff(diffSource);
  const width = gutterWidth(diffHunks);

  type RenderRow =
    { kind: 'header'; text: string } | { kind: 'line'; line: DiffLine };

  const rows: RenderRow[] = [];
  for (const hunk of diffHunks) {
    if (hunk.header) rows.push({ kind: 'header', text: hunk.header });
    for (const line of hunk.lines) rows.push({ kind: 'line', line });
  }

  const snippet: ReactNode[] = [];
  rows.slice(0, MAX_DIFF_LINES).forEach((row, index) => {
    if (row.kind === 'header') {
      snippet.push(
        <Text key={`row-${index}`} color={scheme.info} wrap="wrap">
          {row.text}
        </Text>
      );
      return;
    }
    snippet.push(
      <Text
        key={`row-${index}`}
        color={lineColor(row.line.kind, scheme)}
        wrap="wrap"
      >
        {`${String(row.line.lineNumber).padStart(width)} ${row.line.kind}${row.line.content}`}
      </Text>
    );
  });
  if (rows.length > MAX_DIFF_LINES) {
    snippet.push(
      <Text key="omitted" color={scheme.info} wrap="wrap">
        {`… (${rows.length - MAX_DIFF_LINES} more lines)`}
      </Text>
    );
  }

  return (
    <>
      <Text color={scheme.toolResult} wrap="wrap">
        {`✓ file__apply_diff ${path}`}
      </Text>
      <Text wrap="wrap">
        <Text color={scheme.success}>+{additions}</Text>{' '}
        <Text color={scheme.error}>-{deletions}</Text>
        {` across ${hunks} hunk${hunks === 1 ? '' : 's'}`}
      </Text>
      {snippet}
      <Text>{'\n'}</Text>
    </>
  );
}

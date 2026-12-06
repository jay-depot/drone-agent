---
key: plan-file-tool-result-rendering
tags:
  - plan
  - beta
  - tui
  - file-plugin
created: 2026-12-05T19:05:43.388Z
updated: 2026-12-05T19:05:43.388Z
---

# Plan: File Tool Result Rendering

## Goal

Change the TUI rendering of two file tools:

1. `file__read` — raise the preview cap and elide the middle.
2. `file__apply_diff` — add the line-numbered red/green diff snippet.

## Why

The `file__read` block shows only the first 10 lines. This hides the end of the file. The `file__apply_diff` block shows only a one-line diffstat. The original design planned a full diff snippet. Only the diffstat shipped.

## Part A — file__read

### Current behavior

`drone-agent/src/tui/components/FileReadBlock.tsx`. The done branch parses the result. It shows a header, then a syntax-highlighted preview of the first 10 lines, then a gray `===` marker.

### Required behavior

1. Raise the preview cap from 10 lines to 21 lines.
2. If the content has 21 lines or fewer, show all lines.
3. If the content has 22 lines or more, show the first 10 lines, then an ellipsis line, then the last 10 lines.

### Steps

1. Open `FileReadBlock.tsx`.
2. Find the code that slices the content to 10 lines.
3. Replace the slice with this rule:

```ts
const MAX_PREVIEW_LINES = 21;
const ELIDE_HEAD = 10;
const ELIDE_TAIL = 10;

function previewLines(content: string): { lines: string[]; elided: boolean } {
  const lines = content.split('\n');
  if (lines.length <= MAX_PREVIEW_LINES) {
    return { lines, elided: false };
  }
  return {
    lines: [...lines.slice(0, ELIDE_HEAD), '...', ...lines.slice(-ELIDE_TAIL)],
    elided: true,
  };
}
```

4. Render the ellipsis line in the scheme gray color.
5. Keep the syntax highlighting for the shown lines.

## Part B — file__apply_diff

### Current behavior

`drone-agent/src/tui/components/FileApplyDiffBlock.tsx`. The done branch shows a status line and a diffstat line (`+<additions> -<deletions> across <hunks> hunk(s)`). It does not show the diff body.

### Required behavior

Add the line-numbered red/green diff snippet. Show the `-` and `+` lines with context. Show line numbers. Use red and green from `state.scheme`.

### Steps

1. Open `FileApplyDiffBlock.tsx`.
2. Read the tool result. The result has a `diff` field. This field is a plain-text unified diff.
3. Parse the diff into hunks. Each hunk has a header (`@@ ... @@`) and lines with a ` `, `-`, or `+` prefix.
4. Render each hunk:
   - The hunk header in the scheme color.
   - Context lines (` ` prefix) in the default color.
   - Removal lines (`-` prefix) in `scheme.error` (red).
   - Addition lines (`+` prefix) in `scheme.success` (green).
5. Add line numbers to the left of each line. Use the line numbers from the hunk header.
6. Keep the existing diffstat line. It is useful.

### Notes

- The `file__apply_diff` result already contains the plain-text diff. The tool removed ANSI codes on purpose. The TUI adds the color.
- The `drone-agent/src/shared/diff-renderer.ts` file has diff parsing helpers. Check for reuse before you write a new parser.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. Read a file with 5 lines. All lines show.
6. Read a file with 100 lines. The first 10 lines, an ellipsis, and the last 10 lines show.
7. Apply a diff with additions and removals. The snippet shows both with the correct colors and line numbers.
8. Add a test for each block. Cover the elision rule and the diff snippet.

## Order

- Part A and Part B are independent.
- Inside each part, follow the steps in order.

## Risks

- The `===` marker in the read block may be redundant after the change. Decide if it stays.
- The diff parse must handle multiple hunks and a `\ No newline at end of file` marker.

---

key: plan-file-tool-result-rendering
tags:

- plan
- beta
- tui
- file-plugin
  created: 2026-12-05T19:05:43.388Z
  updated: 2026-12-05T19:05:43.388Z

---

# Plan: File Tool Result Rendering

## Goal

Change the TUI rendering of two file tools:

1. `file__read` — raise the preview cap and elide the middle.
2. `file__apply_diff` — add the line-numbered red/green diff snippet.

## Why

The `file__read` block shows only the first 10 lines. This hides the end of the file. The `file__apply_diff` block shows only a one-line diffstat. The original design planned a full diff snippet. Only the diffstat shipped.

## Part A — file__read

### Current behavior

`drone-agent/src/tui/components/FileReadBlock.tsx`. The done branch parses the result. It shows a header, then a syntax-highlighted preview of the first 10 lines, then a gray `===` marker.

### Required behavior

1. Raise the preview cap from 10 lines to 21 lines.
2. If the content has 21 lines or fewer, show all lines.
3. If the content has 22 lines or more, show the first 10 lines, then an ellipsis line, then the last 10 lines.

### Steps

1. Open `FileReadBlock.tsx`.
2. Find the code that slices the content to 10 lines.
3. Replace the slice with this rule:

```ts
const MAX_PREVIEW_LINES = 21;
const ELIDE_HEAD = 10;
const ELIDE_TAIL = 10;

function previewLines(content: string): { lines: string[]; elided: boolean } {
  const lines = content.split('\n');
  if (lines.length <= MAX_PREVIEW_LINES) {
    return { lines, elided: false };
  }
  return {
    lines: [...lines.slice(0, ELIDE_HEAD), '...', ...lines.slice(-ELIDE_TAIL)],
    elided: true,
  };
}
```

4. Render the ellipsis line in the scheme gray color.
5. Keep the syntax highlighting for the shown lines.

## Part B — file__apply_diff

### Current behavior

`drone-agent/src/tui/components/FileApplyDiffBlock.tsx`. The done branch shows a status line and a diffstat line (`+<additions> -<deletions> across <hunks> hunk(s)`). It does not show the diff body.

### Required behavior

Add the line-numbered red/green diff snippet. Show the `-` and `+` lines with context. Show line numbers. Use red and green from `state.scheme`.

### Steps

1. Open `FileApplyDiffBlock.tsx`.
2. Read the tool result. The result has a `diff` field. This field is a plain-text unified diff.
3. Parse the diff into hunks. Each hunk has a header (`@@ ... @@`) and lines with a ` `, `-`, or `+` prefix.
4. Render each hunk:
   - The hunk header in the scheme color.
   - Context lines (` ` prefix) in the default color.
   - Removal lines (`-` prefix) in `scheme.error` (red).
   - Addition lines (`+` prefix) in `scheme.success` (green).
5. Add line numbers to the left of each line. Use the line numbers from the hunk header.
6. Keep the existing diffstat line. It is useful.

### Notes

- The `file__apply_diff` result already contains the plain-text diff. The tool removed ANSI codes on purpose. The TUI adds the color.
- The `drone-agent/src/shared/diff-renderer.ts` file has diff parsing helpers. Check for reuse before you write a new parser.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. Read a file with 5 lines. All lines show.
6. Read a file with 100 lines. The first 10 lines, an ellipsis, and the last 10 lines show.
7. Apply a diff with additions and removals. The snippet shows both with the correct colors and line numbers.
8. Add a test for each block. Cover the elision rule and the diff snippet.

## Order

- Part A and Part B are independent.
- Inside each part, follow the steps in order.

## Risks

- The `===` marker in the read block may be redundant after the change. Decide if it stays.
- The diff parse must handle multiple hunks and a `\ No newline at end of file` marker.

## Execution summary (2026-12-05, commit 7ed64655)

Status: COMPLETE. Branch `feat/file-tool-result-rendering`.

### Part A — FileReadBlock

- Added `previewLines()` with `MAX_PREVIEW_LINES = 21`, `ELIDE_HEAD = 10`,
  `ELIDE_TAIL = 10` exactly as the plan specified.
- Extracted a `highlightCode()` helper so the head and tail blocks share one
  lowlight/render call. Both keep syntax highlighting and width mode.
- The ellipsis line renders in literal `gray`.
- DECISION (Risks item): the `===` marker is REMOVED. The ellipsis is now the
  truncation cue; keeping both doubled the "more content" signal.

### Part B — FileApplyDiffBlock

- Renders the line-numbered red/green snippet under the status + diffstat lines.
  Hunk header = `scheme.info`; context = default; removal = `scheme.error`;
  addition = `scheme.success`. Line numbers are right-aligned to a per-block
  gutter width. The diffstat line is kept.

### Plan gap found and resolved (important)

The plan says the result's `diff` field "is a plain-text unified diff" whose
`@@` header carries line numbers, and that the parser must handle a
`\ No newline at end of file` marker. This is FALSE for the current code.

`renderDiffV2` (`shared/diff-renderer.ts`) emits a CUSTOM header:
`@@ <anchor> @@ -<oldCount> +<newCount> (fuzz: N)` — counts only, NO start line,
and no `\ No newline` marker. Git history (`6d64fa0e`) shows the header used to
carry line numbers (`@@ -<startLine>,<count> +...`) but was changed.

RESOLUTION (best judgement, per persona brief for plan gaps): render the snippet
from the tool's `patch` ARGUMENT (`state.arguments.patch`), which IS a standard
unified diff with real line numbers. On the done branch the tool only returns
success when every hunk applied, so the input patch body and the result diff
describe the same changes. `result.diff` is used only as a fallback when no
`patch` argument is present. The parser skips `---`/`+++` headers and
`\`-markers, and treats a patch with no `@@` header as one hunk numbered from 1.

Note: `applyEditToBody` (memory / notepad / swarm-wiki edit) shares
`renderDiffV2` but was NOT touched — only the two TUI components changed.

### Validation (all pass)

LSP clean; `pnpm -r run build` OK; `pnpm run lint` OK; `pnpm run test` OK
(375 files, 4900 passed / 19 skipped). Manual smoke: 5-line file shows all
lines; 100-line file shows L1..L10, `...`, L91..L100 (no L11); a REAL
`file__apply_diff` (input patch applied to a temp file) renders
`1  alpha` / `2 -beta` / `2 +BETA` / `3  gamma` / `4 -delta` / `4 +DELTA` /
`5  epsilon` with red/green SGR and correct per-hunk numbers.

### Tests

`drone-agent/test/pretty-tool-output.test.tsx`: rewrote the two FileReadBlock
preview tests for the 21/22-line boundary; added three FileApplyDiffBlock
snippet tests (single hunk colors + numbers, multi-hunk per-header numbering,
headerless patch with no-newline marker). 35 tests in the file, all green.

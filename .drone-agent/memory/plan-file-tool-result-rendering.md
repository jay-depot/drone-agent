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

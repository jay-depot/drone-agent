---
tags: [decision, adr, tui, file-plugin, diff, render-component]
related:
  [
    047-plugin-customizable-tool-render.md,
    073-apply-diff-matching-cascade-redesign.md,
    172-tui-long-line-padding-fix.md,
    237-serialize-file-tool-writes.md,
  ]
---

# 292 — File tool result rendering: `file__read` elision + `file__apply_diff` diff snippet

**Summary**: Two TUI blocks for the `file` plugin under-showed their results.
`FileReadBlock` previewed only the first 10 lines of `file__read`, so the end of a
file was invisible. `FileApplyDiffBlock` showed only a one-line diffstat
(`+A -D across N hunks`) and no diff body. This ADR raises the `file__read`
preview cap to 21 lines and elides the middle (first 10, a `...` line, last 10),
and renders a line-numbered red/green diff snippet in the `file__apply_diff`
block, keeping the diffstat line. The snippet is parsed from the tool's `patch`
argument, not the result's `diff` field, because the result diff is a
`renderDiffV2` custom format whose header carries counts, not line numbers.

**Status**: Implemented (branch `feat/file-tool-result-rendering`, 2026-12-05)

## Context

Both blocks are custom tool render components (ADR
[047](047-plugin-customizable-tool-render.md)): they receive a `ToolRenderState`
and return JSX. `file__read` returns JSON with `path`, `totalLines`, `startLine`,
`endLine`, and `content`; `file__apply_diff` returns JSON with `path`, `patched`,
`summary` (`hunks`/`additions`/`deletions`), and `diff`.

`FileReadBlock` sliced `content` to its first 10 lines, rendered them
syntax-highlighted, then a gray `===` marker. A file longer than 10 lines showed
no tail at all.

`FileApplyDiffBlock` rendered a status line and a diffstat line, and never the
diff body. The original design set `git__diff` (ADR
[047](047-plugin-customizable-tool-render.md)) as the diff-consuming precedent;
the file diff block shipped diffstat-only.

### The `diff` field is not a standard unified diff

The originating plan (`plan-file-tool-result-rendering`) assumed `result.diff` is
a plain unified diff whose `@@ -start,count +start,count @@` header carries line
numbers, and that a `\ No newline at end of file` marker must be handled. That is
wrong for the current code. `renderDiffV2`
(`drone-agent/src/shared/diff-renderer.ts`) emits a **custom** header:

```
@@ <anchor> @@ -<oldCount> +<newCount> (fuzz: N)
```

It carries **counts only** — no start line — and no `\ No newline` marker. Git
history (`6d64fa0e`) shows the header used to carry line numbers
(`@@ -<startLine>,<count> +...`); it changed when the renderer was generalized for
the content-anchor matcher. The standard-diff description in the plan matches the
tool's **input** `patch`, not the result.

## Decision

### D1 — Raise the `file__read` preview cap and elide the middle

The cap rises from 10 to 21 lines. Content of 21 lines or fewer shows in full.
Content of 22 lines or more shows the first 10 lines, a `...` line, then the last
10 lines. A small `previewLines(content)` helper returns the lines plus an
`elided` flag; a shared `highlightCode()` helper runs the
lowlight/`renderHighlightedTree` call for both the head and the tail fragments, so
syntax highlighting and the `ceil(L/W)·W` width mode (ADR
[172](172-tui-long-line-padding-fix.md)) are kept for both.

### D2 — Remove the `===` marker

`FileReadBlock`'s trailing gray `===` marker is removed. The ellipsis line is now
the truncation cue; keeping both doubled the "more content" signal.

### D3 — Render a line-numbered diff snippet in `FileApplyDiffBlock`

The block renders the diff body below the status and diffstat lines. For each
hunk: the `@@` header in `scheme.info`, context lines in the default color,
removal lines in `scheme.error`, addition lines in `scheme.success`. Each line is
prefixed with its line number, right-aligned to a per-block gutter width. The
existing diffstat line is kept.

### D4 — Parse the snippet from the `patch` argument, not `result.diff`

The snippet is parsed from `state.arguments.patch` (the tool's input), which is a
standard unified diff with real line numbers; `result.diff` is used only as a
fallback when no `patch` argument is present. On the `done` branch the tool
returns success only when every hunk applied, so the input patch body and the
result diff describe the same changes.

### D5 — Number lines per prefix, and skip headers and markers

`parseDiff` walks the diff. A `@@` line starts a hunk and seeds the old/new
counters from the header's start numbers (falling back to 1 when the header is
absent). Context (` `) and removal (`-`) lines consume the old-file counter;
addition (`+`) lines consume the new-file counter; a context line advances both.
The `---`/`+++` file headers and a `\ No newline at end of file` marker are
skipped. A patch with no `@@` header is rendered as one synthetic hunk numbered
from 1. The parser is defensive about the standard form; the `renderDiffV2`
fallback path, which has no start numbers, still renders with a best-effort
gutter.

## Consequences

- A long file's tail is visible in the `file__read` block; a large file is
  summarized (head + tail) rather than head-only.
- The `file__apply_diff` block shows what changed, with line numbers and red/green
  color, matching the `git__diff` (`GitDiffBlock`) treatment.
- Both blocks are display-only; the tool results are unchanged. `applyEditToBody`
  (the memory / notepad / swarm-wiki edit path) also uses `renderDiffV2` but is
  **not** touched — only the two TUI components changed.
- A test covers the 21/22-line boundary, the head/ellipsis/tail elision, single-
  and multi-hunk numbering, the red/green SGR codes, and a headerless patch with a
  no-newline marker.

## Related

- [047-plugin-customizable-tool-render](047-plugin-customizable-tool-render.md) — the `renderComponent` mechanism these blocks use
- [073-apply-diff-matching-cascade-redesign](073-apply-diff-matching-cascade-redesign.md) — the `renderDiffV2` header format
- [172-tui-long-line-padding-fix](172-tui-long-line-padding-fix.md) — the width mode the preview keeps
- [237-serialize-file-tool-writes](237-serialize-file-tool-writes.md) — the same file plugin's tools

---
tags: [decision, tui, rendering, subagent]
related:
  [
    080-subagent-dispatch-pretty-output.md,
    288-per-call-tool-result-events-and-call-id.md,
    concepts/subagent.md,
    modules/drone-agent-tui.md,
  ]
---

# ADR 289: Subagent Dispatch Title Header

**Status**: Implemented (branch `fix/tui-tool-call-feedback`, 2026-12-05)

## Context

ADR 080 gave `subagent__dispatch` a custom TUI render component. The component shows the full kickoff prompt as Markdown. The kickoff prompt is usually long. The block is therefore wordy, and the useful information is hard to read.

## Decision

The block shows a short title line instead of the full kickoff prompt.

### `title` argument

The `subagent__dispatch` tool gains an optional string argument, `title`. The schema description tells the model to keep it short and to always send it. The argument is for display only. The child subagent does not receive it.

`required` stays `['task']`. The `title` argument is optional.

### Fallback

If the model does not send a `title`, the block shows the first line of the `task` argument.

### Display cap

The displayed title text is capped at 80 characters. The code uses the existing `preview()` helper from `drone-agent/src/tui/shared/format.ts` with a new `HEADER_MAX = 80` constant.

### Header

- With a persona and a title: `… subagent__dispatch - <persona> · <title>`
- With no persona: `… subagent__dispatch · <title>`
- With no title text at all: `… subagent__dispatch - <persona>` (or `… subagent__dispatch`)

The indicator (`…`, `✓`, `✗`), the elapsed-time indicator, and the header color do not change.

### Task block and rule

The full `task` Markdown block is removed from all three states (running, done, error).

The thin rule (`─────`) shows only in the done state and the error state. The running state does not show the rule.

### Tests

New pure tests cover `deriveHeaderTitle` (a new exported helper in `SubagentDispatchBlock.tsx`). New render tests cover the explicit title, the first-line fallback, and the rule position.

## Consequences

### Positive

- The block header is one short line. The user can read it at a glance.
- The model controls the display text. A missing `title` degrades gracefully to the first task line.
- The display cap protects the layout from a long title.

### Negative

- The model can ignore the "keep it short" instruction. The 80-character cap is a display cap only. The runtime does not validate tool input against `inputSchema`, so `required` is advisory.
- The block no longer shows the full task. The user must read the result or the child transcript for detail.

## Related

Corrects ADR [080](080-subagent-dispatch-pretty-output.md), section "SubagentDispatchBlock Component": the block no longer shows the markdown-rendered kickoff, and the divider is not unconditional.

- [080-subagent-dispatch-pretty-output](080-subagent-dispatch-pretty-output.md) — the original custom render component
- [288-per-call-tool-result-events-and-call-id](288-per-call-tool-result-events-and-call-id.md) — `ToolRenderState` gains `elapsedMs`; `SubagentDispatchBlock` shows recent activity + elapsed time
- subagent — Subagent system documentation
- [drone-agent-tui](../../drone-agent/src/tui/) — TUI module documentation

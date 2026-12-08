---
tags: [decision, adr, tui, rendering, subagent]
related:
  [
    080-subagent-dispatch-pretty-output.md,
    289-subagent-dispatch-title-header.md,
    288-per-call-tool-result-events-and-call-id.md,
  ]
---

# 297 — Subagent dispatch progress rows are one line

**Status**: Implemented

## Context

The `subagent__dispatch` TUI block shows the last 5 action rows while the subagent runs. Each row uses `wrap="wrap"`. A long row uses more than one terminal row. A row with an embedded newline also uses more than one terminal row. The block changes height while the subagent runs. The terminal view moves. The user cannot read the screen.

## Decision

**D1** Every action row uses exactly one terminal row.

**D2** The block flattens each action text with the `preview()` helper from `drone-agent/src/tui/shared/format.ts`. `preview()` replaces each white-space run with one space, trims the ends, cuts at 200 characters, and adds `…`. An embedded newline cannot add a row.

**D3** The block renders each action row with Ink `wrap="truncate-end"`. Ink cuts the text at the container width. A long line cannot add a row.

**D4** The `done:` action row stops the `Markdown` component. The row uses a `Text` element and the `info` color. The row has a `✓ ` prefix, in the same shape as the `error` row.

**D5** The header row does not change. It keeps `wrap="wrap"`. It shows the elapsed-time suffix.

**D6** The committed result block does not change. The `done` and `error` states keep the markdown-rendered result.

## Consequences

- The block has a constant height of at most 5 action rows while the subagent runs. The terminal does not jump.
- A long action line is cut. The user reads the first part only. The child transcript keeps the full text.
- The action queue is a status view. It is not a log.
- `preview()` and `wrap="truncate-end"` are both necessary. `preview()` removes embedded newlines. `truncate-end` stops the width wrap. One mechanism alone is not sufficient.

## Related

- [080-subagent-dispatch-pretty-output](080-subagent-dispatch-pretty-output.md)
- [289-subagent-dispatch-title-header](289-subagent-dispatch-title-header.md)
- [288-per-call-tool-result-events-and-call-id](288-per-call-tool-result-events-and-call-id.md)

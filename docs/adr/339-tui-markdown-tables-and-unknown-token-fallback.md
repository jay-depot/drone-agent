# 339 — TUI markdown tables and the unknown-token fallback

**Status**: Implemented (2026-12-31, branch `fix/tui-markdown-tables`)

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

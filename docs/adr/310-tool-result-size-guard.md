---
tags:
  [decision, tool-results, tui, context-budget, file-glob, bug-fix, drone-agent]
related:
  [
    096-tool-result-token-truncation.md,
    268-gateway-outbound-message-splitting.md,
    292-file-read-result-rendering.md,
    297-subagent-dispatch-progress-one-line-actions.md,
  ]
---

# 310 — A layered tool-result size guard

**Status**: Implemented

## Context

The agent has a framework-level guard against over-large tool results: ADR
[096](096-tool-result-token-truncation.md) —
`session.maxToolResultTokensPercent` (default 15 percent of the resolved context
window). The conversation service applies it one time, in `executeToolCalls`,
before the session append. It covers every tool generically. `0` disables it.

The guard has six holes. A `file__glob` result of ~629 KB (from a real session
log) escaped all of them: it overran the context window (which triggered a
safety trim) and drew a large block of text in the terminal (the "white wall").
That tool returns every match with no cap and no excludes; the 15 percent cap
then cut the JSON in the middle; the block could not parse the JSON and fell
back to the unbounded `✓ ${result}` path. That path is the text wall.

### The six holes

- **H1 — the TUI gets the raw result.** The per-call
  `emit({ kind: 'toolResult', ... })` fires inside the `Promise.all` map, before
  the truncation block. The TUI receives the untruncated content. The TUI commits
  on this per-call event, so it never sees the truncated form.
- **H2 — the render blocks draw the full result.** Many custom blocks render
  `state.result` and `state.outputLines` with no cap. Only `ToolCallProgress`
  and the running `SubagentDispatchBlock` rows used `preview()`. The
  `✓ ${result}` fallback path (used when the JSON cannot parse) is unbounded.
- **H3 — no aggregate cap.** The guard caps each result at 15 percent. A batch
  of parallel calls, or several iterations, can sum past 100 percent of the
  window and trigger a safety trim.
- **H4 — error results bypass the guard.** The truncation loop matched
  `kind === 'ok'` only. An error result went through whole.
- **H5 — the estimator undercounts dense text.** `estimateTextTokens` uses
  chars/4. Dense output (minified JSON, base64, code) can be far more real
  tokens, so "15 percent of the window" can be much larger in fact. **Deferred
  to its own ADR.**
- **H6 — bypass append paths.** `appendSyntheticToolExchange` (skills recall,
  session import), the slash handlers, and `interactive.ts` append results
  directly. They do not pass through `executeToolCalls`, so the guard never
  ran for them.

## Decision

**D1 — Fix both layers.** Fix the TUI render path and the session budget path.

**D2 — Layered fix.** Cap at the producer, cap at the bridge, and summarize in
the blocks. A block shows a summary of the session data. A block does not show a
second full copy.

**D3 — Add a per-batch cap.** Shed in document order. Add an omission marker.
New key `session.maxToolBatchTokensPercent`, default 30.

**D4 — Template the JSON-emitting blocks.** Give the blocks a summary render
and a thin backstop, so the raw-JSON `✓ ${result}` wall is designed out.

**D5 — Split the caps.** Apply the per-result cap before the per-call emit.
Apply the per-batch cap at the session-append seam only. Emit a `notice` when
the batch budget is exceeded. This keeps the ADR [288] early-emit behaviour. The
TUI shows all capped rows; the session context is budget-bounded. The two
diverge only in the pathological case.

**D6 — Make the guard unconditional and central.** Remove the `kind === 'ok'`
condition. Use one shared pure function `capToolResultContent`. Call it from the
loop and from every append path (H4, H6).

**D7 — Change the `file__glob` and `file__list` results.** Return relative
paths. Apply default excludes. Add a match cap with `totalMatches` and
`truncated` fields.

**D8 — Add the config key `file.globMaxResults`, default 500.** Add the tool
argument `maxResults`. The argument can only lower the value.

**D9 — Put the default excludes in one shared constant**
`drone-agent/src/shared/default-ignores.ts`. Do not change the search plugin in
this work.

**D10 — Add shared helpers `summarizeLines` and `summarizeText` in
`drone-agent/src/tui/shared/format.ts`.** Per-block line budgets: glob 20,
list 20, diff and show 40, apply_diff 30, blob blocks 15.

**D11 — Set the bridge backstop limits.** 2000 lines or 128 KB for the progress
buffer (keep the tail). 2 MB for one result string.

**D12 — Include `file__list` in the same work as `file__glob`.**

## Files changed

- `drone-core/src/config-types.ts` — `maxToolBatchTokensPercent`,
  `DroneFileConfig`, defaults.
- `drone-core/src/config-schema.ts`, `drone-core/src/config-keys.ts` — schema
  and key list.
- `drone-agent/src/runtime/cap-tool-result.ts` — new shared pure helpers
  `capToolResultContent`, `resolveTokenBudget`, `resolveToolResultBudget`.
- `drone-agent/src/runtime/tool-result-budget.ts` — new `applyBatchBudget` and
  `OMITTED_TOOL_RESULT_MARKER`.
- `drone-agent/src/runtime/conversation-service.ts` — resolve the two budgets
  once per batch; cap each result before the per-call emit; replace the old
  `truncateToolResult` block with the batch cap and the notice.
- `drone-agent/src/shared/synthetic-tool-exchange.ts` — cap the content.
- `drone-agent/src/plugins/skills/index.ts`,
  `drone-agent/src/plugins/swarm/session-import.ts`,
  `drone-agent/src/plugins/swarm/index.ts`,
  `drone-agent/src/plugins/swarm/session-command.ts`,
  `drone-agent/src/interactive.ts` — pass the per-result budget.
- `drone-agent/src/shared/default-ignores.ts` — new shared excludes.
- `drone-agent/src/plugins/file.ts` — relative paths, excludes, caps,
  `totalMatches`/`totalItems`/`truncated`, `maxResults` argument.
- `drone-agent/src/tui/shared/format.ts` — `summarizeLines`, `summarizeText`.
- `drone-agent/src/tui/components/*` and
  `drone-agent/src/plugins/git/components/ShowBlock.tsx` — apply the summaries.
- `drone-agent/src/tui/hooks/useConversationEventBridge.tsx` — backstop caps.

## Consequences

The TUI and the session now see the same per-result content (H1 closed). The
batch budget bounds a turn's total tool output (H3 closed). The guard applies to
errors and to every append path (H4, H6 closed). The append-path rule lives in
one shared pure function, so the two paths cannot drift (D6). The `file__glob`
and `file__list` results stay small and useful.

`estimateTextTokens` still undercounts dense text (H5). The default excludes are
not yet user-configurable.

## Validation

Every changed block test fails when the matching source change is reverted. The
per-call-event cap test, the batch-cap test, the default-excludes test, and the
glob-block summary test each fail on the reverted tree. A live `file__glob` for
`**/*.mjs` in this repository excludes `node_modules`, uses relative paths, and
stays under 20 KB.

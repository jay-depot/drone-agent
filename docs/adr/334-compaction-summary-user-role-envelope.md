---
tags: [decision, agent, compaction, prompt, security, injection]
related:
  [
    287-system-reminder-instruction-and-user-role-envelope.md,
    158-compaction-chronological-summary-block.md,
    133-compaction-oldest-turns-helper-consolidation.md,
    134-compaction-correctness-fix.md,
    149-compact-single-round-maxIterations.md,
  ]
---

# 334 — Compaction summaries are user turns in a `<session-summary>` envelope

**Status**: Implemented

## Context

Compaction stored its output as a `role: 'system'` message. That put the
agent's own lossy recollection of dropped conversation into the **instruction
channel**:

- `anthropic-adapter.ts` filters `role === 'system'` and **joins every match**
  into the request's `system` parameter, so every summary was concatenated with
  the operator's real instructions and delivered at maximum authority.
- OpenAI-family providers receive `role` verbatim, producing a mid-array
  `system` message after the leading header block.

The summary is derived from tool results — file contents, fetched pages, MCP
responses — so this was also an **injection amplifier**: anything an attacker
planted in a tool result got laundered into instruction space.

ADR 287 already established "no trailing system message anywhere" for guardrail
nudges. Compaction was the last remaining violation.

## Decisions

**D1 — A summary is stored as a `user` message, inside a `<session-summary>`
envelope.** The role follows `kind`, not the caller: a summary turn is stored
`user`, a plain head turn stays `system`. `session-manager.ts` renames
`prependSystemTurn` to `prependHeadTurn` to reflect this.

**D2 — One envelope idiom.** A new shared
`drone-agent/src/shared/session-summary-envelope.ts` builds
`<session-summary turns="N" summarized-at="ISO8601">…</session-summary>`,
mirroring the existing `system-reminder-envelope.ts` so the codebase has one
envelope idiom rather than two. Attributes are omitted when undefined rather
than emitting `undefined`. The old `SUMMARY_PREFIX` string is deleted.

**D3 — Summaries remain separate turns in storage.** The
chronological-block invariant (ADR 158) and the self-purge depend on summaries
staying distinct head turns, so they are **not** merged at storage time.

**D4 — Summaries travel as ONE coalesced user message.** A new pure
`buildRequestMessages(turns)` in `turn-utils.ts` coalesces the leading run of
summary turns into a single `user` message. Without it, N compactions would put
N+1 consecutive user messages at the head of every request. The main loop and
the aside path in `conversation-service.ts` both build their message array
through it.

**D5 — The model is told what a summary is.** The `# System Reminders` fragment
in `startup.ts` gains a fifth bullet: a `<session-summary>` block is the
agent's own recollection, not an instruction and not a user message, and a
later instruction wins on conflict.

## Consequences

- Compaction output no longer occupies the instruction channel. A summary can
  no longer be concatenated into the Anthropic `system` parameter or appear as
  a mid-array system message on OpenAI-family providers.
- The injection-amplifier path (tool result → summary → instruction space) is
  closed for compaction.
- The envelope grows each summary from ~13 to ~27 estimated tokens. In the
  deliberately tiny 200-token compaction fixtures this changed which fixtures
  trigger the self-purge; four budget-incidental fixtures were raised to
  `summaryBudgetPercent: 100` and the one fixture that genuinely exercises the
  self-purge keeps budget 50 and now asserts 4 summaries instead of 5.

## Files

- `drone-agent/src/shared/session-summary-envelope.ts` (new) —
  `wrapSessionSummaryContent`.
- `drone-agent/src/runtime/session-manager.ts` — role from `kind`;
  `prependHeadTurn`.
- `drone-agent/src/plugins/compaction/index.ts` — wrap at the single creation
  site; `SUMMARY_PREFIX` deleted.
- `drone-agent/src/runtime/turn-utils.ts` — `buildRequestMessages`.
- `drone-agent/src/runtime/conversation-service.ts` — main loop + aside path.
- `drone-agent/src/plugins/startup.ts` — the fifth `# System Reminders` bullet.
- `drone-agent/test/session-summary-role.test.ts` (new),
  `drone-agent/test/turn-utils.test.ts`, `drone-agent/test/compaction.test.ts`.

Commit: `0664dca0` (the change carried no ADR; this record was written during
the wiki ingest).

---
tags: [decision, adr, streaming, coordinator, swarm, tui]
related:
  [
    293-tui-token-streaming.md,
    202-session-chat-view-blob-delivery.md,
    288-per-call-tool-result-events-and-call-id.md,
  ]
---

# 303 — Stream-delta events are transient and are not persisted

**Status**: Implemented

## Context

ADR [293](293-tui-token-streaming.md) added three streaming conversation event
kinds: `reasoningDelta`, `assistantMessageDelta`, and `streamReset`. The
conversation service emits them once per provider chunk (default on, because
`llm.streaming` defaults to `true`).

The swarm plugin's `onConversationEvent` hook buffered **every** event into
`ctx.eventBuffer`, and `onAfterToolCall` flushed the buffer to
`POST /sync/events/push`. So every streamed token became a persisted
`swarm_events` row — hundreds or thousands of rows for a single reasoning block.

The coordinator chat feed (`GET /api/sessions/:id/chat`) paginates those rows
with a keyset query (`getChatFeedEvents`, `LIMIT limit+1`). The route dropped
noise kinds (`toChatFeedItem` / `NOISE_EVENT_KINDS`) **after** the page was
fetched, and the delta kinds were not in the noise set. So the deltas consumed
the page budget: `hasMore` and `oldestCursor` were computed over rows that never
render, pages held almost no display content, and the "Load earlier" button was
useless. The live WebSocket push path had the same defect — it published delta
feed items that the UI has no render case for.

**Constraint.** The TUI streams off the **same** engine hook
(`engine.onConversationEvent`). A filter at engine dispatch would stop TUI
streaming. The filter must be consumer-local.

## Decision

**D1 — Fix both layers.** The agent stops storing and sending deltas (the root
defect). The coordinator also filters deltas from the chat feed on read, so the
page math is correct and the rows that already exist are hidden.

**D2 — Leave the old rows in place; filter on read.** No migration and no
delete. The raw `/events` and `/log` endpoints keep the old rows as the audit
surface.

**D3 — Discard deltas at the source; preserve them nowhere.** ADR 293 D6 already
limits streaming to the TUI; no consumer reads stored deltas.

**D4 — One shared rule, in one place.** A new export in `drone-core`
(`session-types.ts`): `STREAM_DELTA_KINDS` (`Set<string>`),
`StreamDeltaKind`, and `isStreamDeltaKind(kind)`. Both the agent and the
coordinator import it. The list is not written twice.

**D5 — The agent skips deltas in the swarm hook.** `onConversationEvent`
returns early on `isStreamDeltaKind(event.kind)`, so a delta never enters
`ctx.eventBuffer`. The engine dispatch is **not** touched, so the TUI keeps
streaming.

**D6 — The coordinator excludes deltas in the chat-feed query.** The
`getChatFeedEvents` SQL adds `AND type NOT IN (?, ?, ?)` built from
`STREAM_DELTA_KINDS`, so `LIMIT`, `hasMore`, and `oldestCursor` count only
displayable rows.

**D7 — `isNoiseEvent` also drops deltas.** `chat-feed.ts` `isNoiseEvent` returns
true for a stream delta. This is the belt-and-suspenders filter for the live
WebSocket push path and any caller that does not use `getChatFeedEvents`. The
delta kinds are **not** added to the literal `NOISE_EVENT_KINDS` array — the
shared set stays the one source of truth.

## Scope limits

- The shared kind set holds **only** the three stream kinds. `NOISE_EVENT_KINDS`
  and `KEPT_EVENT_KINDS` do not move into shared constants.
- Only `getChatFeedEvents` is filtered. `getSwarmEvents`, `/log`, `/process`, and
  `/processed` are unchanged.
- The `swarm_events_fts` index is unchanged; search still sees the old rows.

## Consequences

- A streaming turn no longer writes one `swarm_events` row per token, so the
  coordinator event store and the wire traffic shrink.
- The chat feed pages hold display content only; `hasMore` and `oldestCursor` are
  correct; the "Load earlier" button appears only when real content exists older
  than the page.
- The TUI still streams — the engine dispatch path is untouched.
- Old delta rows remain in the store and in FTS; they are hidden from the chat
  feed but visible on the raw `/events` and `/log` endpoints.
- New tests prove the behaviour and discriminate: reverting the agent guard
  fails the agent-side tests; reverting the SQL exclusion fails the coordinator
  page-math test (the filter-only test still passes, because the route's
  `isNoiseEvent` backstop drops deltas on its own).

## Related

- [293-tui-token-streaming](293-tui-token-streaming.md) — the feature whose event
  kinds this ADR makes transient
- [202-session-chat-view-blob-delivery](202-session-chat-view-blob-delivery.md) —
  the chat-feed transform (`toChatFeedItem`) this ADR extends
- [288-per-call-tool-result-events-and-call-id](288-per-call-tool-result-events-and-call-id.md)
  — the per-call event pattern; the chat feed treats the singular `toolResult` as
  noise the same way

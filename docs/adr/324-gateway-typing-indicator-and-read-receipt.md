---
tags:
  [
    decision,
    drone-gateway,
    matrix,
    adapter,
    typing-indicator,
    read-receipt,
    adr,
  ]
related:
  [
    decisions/059-matrix-adapter.md,
    decisions/268-gateway-outbound-message-splitting.md,
    decisions/323-gateway-inactivity-timeout-and-safe-restart.md,
  ]
---

# 324: Gateway typing indicator and read receipt span the turn

**Status**: Implemented (2026-12-13) · **Branch**: `rc/beta-1`

**Summary**: The Matrix typing indicator and read receipt both lived inside `MatrixServiceAdapter.sendMessage()`, so they fired at reply-post time — the one moment neither is useful — and the typing notification was hard-coded to a 5 s expiry, which blinks off long before a typical 30-60 s turn ends. The two are lifted onto an optional adapter surface and driven by the engine for the whole processing window.

## Context

A chat user reads a typing indicator as "the bot is working on your message" and a read receipt as "the bot has seen your message". Both were emitted by `sendMessage`, i.e. when the reply was already composed and about to post. The indicator appeared at the end of the work it was supposed to announce, and the receipt landed only after the turn completed.

Two constants were also wrong for the job: the typing notification was hard-coded to a 5 s expiry, and the adapter had no way to target the specific inbound event being answered (it kept a `lastEvent` per conversation, which a burst overwrites and a reconnect invalidates).

## Decision

**D1 — Move both onto an optional adapter surface.** `ServiceAdapter` (`drone-gateway/src/types.ts`) gains two optional, best-effort methods:

```ts
setTyping?(conversationId: string, on: boolean): Promise<void>;
sendReadReceipt?(conversationId: string, platformRef?: string): Promise<void>;
```

Both are optional so a platform with no typing concept simply omits them, and both are best-effort so a cosmetic failure never fails a turn.

**D2 — The engine drives them for the whole turn.** The engine wraps dispatch in `beginProcessing(adapterId, conversationId, platformRef)` / `endProcessing(...)` on BOTH the per-message and the batch path. The indicator therefore spans the whole turn, and the receipt lands as soon as processing starts. `beginProcessing` posts the read receipt for the exact inbound event and starts typing; `endProcessing` stops it.

**D3 — Ref-counted typing, refreshed inside the expiry.** Typing bookkeeping is per `(adapterId, conversationId)` (`TypingState`, keyed `${adapterId}\0${conversationId}`) with an in-flight count, so a queued turn does not blink the indicator off between turns. A live timer re-sends the indicator every `TYPING_REFRESH_MS` (15 s), inside Matrix's 30 s expiry. `stop()` clears every live refresh timer before the adapters go away.

**D4 — `injectMessage` does NOT call `beginProcessing`.** A literal injection post has no turn, so a typing indicator would be a lie.

**D5 — Matrix resolves the exact event, not a guess.** `findEvent(conversationId, roomId, platformRef)` prefers the caller-supplied `platformRef` (the exact inbound event being answered) and falls back to `lastEvent` only when none is given.

## Alternatives considered

- **Keep both in `sendMessage` and only fix the expiry.** Rejected: the placement is the defect, not just the constant — a longer expiry would still start the indicator at post time.
- **Drive typing from the adapter itself on inbound.** Rejected: only the engine knows when a turn begins and ends (batching, the serial tail, cancellation), so the adapter cannot know when to stop.

## Consequences

- A chat user sees the bot "working" for the whole turn and the message marked read on arrival, not at reply time.
- Six matrix-adapter tests asserted the old send-path behaviour and were rewritten to assert the send path leaves typing and receipts alone.
- Files changed: `drone-gateway/src/types.ts`, `drone-gateway/src/adapters/matrix.ts`, `drone-gateway/src/engine.ts`, `drone-gateway/test/matrix-adapter.test.ts`.
- Per the meta convention that ADRs are written even when a commit carries none (the ADR 288 precedent), this ADR records a decision that shipped without one.

---
tags: [decision, gateway, loop-guard, circuit-breaker, multi-bot, bug-fix]
related:
  [
    250-gateway-surface-modes.md,
    305-gateway-dispatch-error-containment.md,
    306-gateway-inject-error-mapping.md,
    268-gateway-outbound-message-splitting.md,
  ]
---

# 309 — A per-surface consecutive-bot-turn circuit breaker for the gateway

**Status**: Implemented

## Context

The Matrix adapter drops only its **own** user id from inbound
(`drone-gateway/src/adapters/matrix.ts` — `if (!sender || sender === this.config.userId) return;`).
Bot A's post is ordinary inbound for adapter B. Two gateway conversations in one
room can therefore drive each other without end.

ADR [250](250-gateway-surface-modes.md) shipped the `active`/`passive` surface
modes that make multi-bot rooms possible. The breaker that bounds the hazard was
designed 2026-10-15 but never built. On 2026-12-09, a grep for
`loopGuard|consecutiveBotTurn|circuitBreaker|maxConsecutiveBotTurns` returned
**zero** matches, so the defect is live on branch `rc/beta-1`. Today the hazard
is dormant — the `bard` bot is `passive` and `druid` (the `active` bot) has not
joined the Council room. It becomes reachable the moment a second `active` bot
joins.

Adjacent defects are already fixed and are **out of scope**: ADR
[305](305-gateway-dispatch-error-containment.md) contains dispatch errors
(BUG-001/G2) and ADRs [268](268-gateway-outbound-message-splitting.md) +
[306](306-gateway-inject-error-mapping.md) bound and report outbound size
(BUG-002/G1). `allowedSenders` is already off by default.

## Decision

**D1 — Trip = drop before any turn.** The guard runs as the first statement of
`GatewayEngine.handleMessage`, above the batch path. A dropped message makes no
surface call and spends no tokens. It recovers on the next human message.

**D2 — Registry.** The bot id set is derived from
`config.serviceAdapters[].config.userId`, plus an optional
`config.loopGuard.extraBotIds: string[]` (default `[]`) for cross-host peers.
One adapter is one bot.

**D3 — Default ON.** `loopGuard.enabled` defaults `true`.
`maxConsecutiveBotTurns` defaults `4`. A single-bot gateway cannot trip the
breaker, because the adapter drops its own `userId`.

**D4 — K allowed, K+1 dropped.** The counter holds consecutive inbound bot
messages. A message is dropped when the count exceeds K. With K=4, four bot
turns pass and the fifth is dropped.

**D5 — Key `(adapterId, conversationId)`.** The key is per-surface, not
room-scoped. A room-scoped key fails for a bot-only DM, where each side computes
a different `dm:<peer>` conversation id.

**D6 — In-memory only.** No store, no migration. A restart clears the counter
(accepted).

**D7 — Log only.** One `warn` line fires on the first trip. No notice is posted
(a notice is itself inbound stimulus).

**D8 — No new dependencies.** The `LoopGuard` class is pure and lives in
`drone-gateway/src/loop-guard.ts`.

**D9 — The guard gates inbound dispatch only.** It does not gate `wake` posts,
the internal `postMessage` seam, or `injectMessage`.

## Consequences

- Two `active` bots in one room are bounded at K+1 consecutive bot turns.
- A wanted multi-turn exchange still works up to the budget.
- A single-bot gateway is unchanged: the adapter drops its own `userId`, so the
  counter never rises.
- The counter is not durable — a restart clears it (accepted).
- `wake`/`postMessage`/`injectMessage` are not gated (D9); only inbound dispatch
  is.
- `drone-gateway/src/config/load.ts` now passes the 750-line soft threshold
  (recorded drift; a split is a separate task).
- Tests cover the K/K+1 boundary, the human reset, the per-conversation key, the
  per-adapter key, the disabled case, the single-trip log, `parseLoopGuard`
  (valid/invalid/absent/non-object), the engine drop, the engine reset, the
  `extraBotIds` peer, and the disabled engine. The engine drop test and the
  loop-guard boundary test fail when the matching source change is reverted, so
  they discriminate.

## Related

- [250-gateway-surface-modes](250-gateway-surface-modes.md) — the `active`/
  `passive` modes that make multi-bot rooms possible and created this hazard
- [305-gateway-dispatch-error-containment](305-gateway-dispatch-error-containment.md)
  — the dispatch-containment half of the same gateway hardening work
- [306-gateway-inject-error-mapping](306-gateway-inject-error-mapping.md) — the
  reporting half of the gateway hardening work
- [268-gateway-outbound-message-splitting](268-gateway-outbound-message-splitting.md)
  — the outbound-size bound; the breaker bounds the inbound-turn count

---
tags:
  [
    decision,
    swarm,
    drone-gateway,
    drone-beacon,
    drone-coordinator,
    drone-swarm-common,
    injection,
    readiness,
    adr,
  ]
related:
  [
    decisions/319-gateway-adapter-scoped-scheduling.md,
    decisions/256-gateway-swarm-extension.md,
    decisions/254-swarm-extension-capability-manifest.md,
    decisions/270-gateway-agent-self-scheduling.md,
  ]
---

# 325: Confirm tools injections end-to-end so "ready" means "tools are live"

**Status**: Implemented (2026-12-13) · **Branch**: `rc/beta-1`

**Summary**: A tools injection was fire-and-forget at every hop — the node wrote a frame, the coordinator forwarded it, the beacon wrote to the agent socket, and "the write did not throw" was the only signal anything happened. So `ScheduleService.isReady()`, which the turn's readiness wait polls, could never be true on a fresh session, and every session paid the full ~5 s timeout before its first message. This adds an ack chain, without adding a network health check.

## Context

The gateway registers a session, injects its `schedule_*` tools, and then the first turn polls `isReady(adapterId, conversationId)` until the schedule registry knows the session ([319](319-gateway-adapter-scoped-scheduling.md)). Registration was gated on nothing: the injection was written and forgotten. A fresh session therefore always stalled ~5 s on the readiness budget before sending its first message.

The agent already applies tool selections synchronously — `applyToolSelection` and `reconcileInjectedTools` both return `void`, so by the time reconcile returns, the tools ARE in the agent's registry. That is exactly the fact every hop was previously guessing at.

## Decision

**D1 — Add an ack chain, not a network health check.** Each hop confirms what it actually did, and the ack means "registered", not "received".

**D2 — `sendWsFrame` is the outbound counterpart to `registerWsHandler`.** `DroneSwarmCapability` (`drone-core/src/capabilities.ts`) gains `sendWsFrame(type: string, payload: unknown): boolean`, returning `false` on a closed socket.

**D3 — The agent acks AFTER reconciling.** The `extensions` plugin sends an `injectionAck` frame after `reconcileInjectedTools` returns, so an ack means the capabilities are in the agent's registry.

**D4 — The beacon arms the waiter BEFORE relaying.** `drone-beacon/src/ws-server.ts` gains `pendingInjectionAcks` + `awaitInjectionAck()`; `handleInject` arms the waiter first, because a fast agent's ack is otherwise lost and a good injection reads as a spurious 202. It waits 5 s (`INJECTION_ACK_TIMEOUT_MS`) and answers `200 {applied:true}` or `202 {applied:false}` — never 5xx, because an unconfirmed injection is not a lost one.

**D5 — The coordinator relays the verdict to the originating node.** `handleInjectFrame` (`drone-coordinator/src/beacon-ws.ts`) awaits the beacon and reports `{type:'injectResult', id, applied}` back to the node. Fragments and reminders stay fire-and-forget — they carry no readiness signal.

**D6 — `injectTools()` returns a verdict with the longest timeout.** `drone-swarm-common` `injectTools()` returns `Promise<{applied: boolean}>` with an 8 s timeout (`INJECT_ACK_TIMEOUT_MS`), deliberately longer than the beacon's 5 s so the beacon's verdict normally wins the race.

**D7 — The gateway registers a session only on confirmation.** `ScheduleService.registerSession()` adds the session to the map only inside the confirmation callback; an unconfirmed injection leaves the session registered as not-schedulable and logs it.

## Alternatives considered

- **Poll a health endpoint instead of acking.** Rejected: a health check answers "is the connection up", not "are the tools in the registry" — the question the readiness gate actually asks.
- **Ack on receipt (the socket write) rather than on reconcile.** Rejected: receipt is the same guess the boolean write already made; only reconcile proves the registry holds the tools.

## Consequences

- A fresh session's first turn can proceed as soon as the injection is confirmed, instead of always paying the ~5 s readiness timeout.
- An unconfirmed injection degrades honestly: the session stays registered but not schedulable, the beacon answers 202 rather than a false 200, and the gateway logs it.
- Tests: `schedule-service.test.ts` mocks now resolve `{applied:true}` and await the async registration (`drone-beacon/test/extension-proxy.test.ts` also updated). 757 gateway tests pass.
- Implementation note recorded by the commit: `tsc -b` without `--force` reported a false clean here (a stale `tsbuildinfo` hid two undefined symbols); all six packages were re-verified with `--force`.
- Files changed: `drone-core/src/capabilities.ts`, `drone-agent/src/plugins/extensions/injection-handlers.ts`, `drone-agent/src/plugins/swarm/index.ts`, `drone-beacon/src/ws-server.ts`, `drone-beacon/src/routes/extension-handlers.ts`, `drone-beacon/src/coordinator-ws.ts`, `drone-coordinator/src/beacon-ws.ts`, `drone-swarm-common/src/extension-server.ts`, `drone-gateway/src/extension-node.ts`, `drone-gateway/src/schedule/service.ts`, and tests.
- Per the meta convention that ADRs are written even when a commit carries none (the ADR 288 precedent), this ADR records a decision that shipped without one.

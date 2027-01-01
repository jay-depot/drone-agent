# 342 — Retry an unconfirmed tools injection, and make the beacon's pre-approval one-shot

**Status**: In progress (2026-12-31, branch `fix/verified-defects-2026-12`, WS3)

## Context

WS3 covers two verified defects that share one property: a failure that the
gateway or the beacon knows about, and then says nothing useful about.

**D5 — an unconfirmed injection is dropped, and it is silent.**
`ScheduleService.registerSession` (`drone-gateway/src/schedule/service.ts`) runs
exactly once per session, from the gateway engine on `sessionStarted`. It calls
`node.injectTools({ target, capabilities })` and registers the session only when
the call resolves `{ applied: true }`. On `{ applied: false }` it logs
`scheduling: tools injection unconfirmed; session not registered` and returns.
The `.catch` swallows. There is no retry on any hop.

`applied` is an end-to-end ack: the agent acks after it reconciles its tool
registry, and the ack must cross the agent socket, the beacon (5 s window) and
the coordinator (8 s / 15 s windows). A cold agent at spawn has not yet
connected, so the first and only attempt misses. The session then never enters
the registry, every `schedule_*` call answers `400 unknown session` (reported as
HTTP 200 by the extension node), and no wake-up is written. The defect is
two-fold: no retry **and** silence.

**D6 — the beacon's pre-approval redeem is unguarded.** The bead is a sibling
workstream (WS3b/WS3c); it is recorded here because it shares this ADR's WS3
scope. The beacon's `--pre-approve-coordinator` redeem is outside any try/catch,
so a throw kills the process before `app.listen`. See the WS3 workstream plan.

## Decision

**D5 — bounded retry, a pending state, and a surfaced failure (no longer a
silent drop).**

1. `INJECT_RETRY_DELAYS_MS = [250, 500, 1000, 2000]` lives in
   `drone-gateway/src/schedule/constants.ts`. The retry budget is the length of
   that list. The first injection stays attempt 1 and takes no delay.
2. `registerSession` marks the session **pending** and calls
   `attemptToolsInjection(sessionId, 1)`. On `{ applied: true }` the session
   becomes ready. On `{ applied: false }` (or a rejection) the service arms a
   timer for the next delay and re-attempts. The attempt count is
   `INJECT_RETRY_DELAYS_MS.length + 1` (5 in total).
3. The retries stop on success, on session end (`unregisterSession` clears the
   timer and both maps), or when the budget is used up.
4. `readiness(adapterId, conversationId)` reports `'ready'`, `'pending'`, or
   `'absent'`. `isReady()` keeps its `boolean` signature (its callers, the
   surface context and the turn's readiness wait, need a boolean) and returns
   `readiness(...) !== 'absent'`. A pending session is NOT reported absent.
5. On exhaustion the service logs at `warn` and at `error` with a clear,
   greppable message: `scheduling: tools injection failed`.

**Rejected:** retry only (leaves the silence — half the defect); a longer ack
timeout (the ack cost is not the fault; the retries run after a failed attempt
and never extend a timeout); event-driven retry on an "agent ready" signal (the
true root-cause fix, but no ready signal is confirmed on this path).

## Consequences

- A cold agent's missed ack no longer costs the session its whole life. The
  session can register on a later attempt once the agent has connected.
- A session that is still retrying reports **pending**, not absent, so the
  turn's readiness wait keeps polling instead of declaring the session absent.
- When every attempt fails, the operator sees an `error`-level line that names
  the failure. No operator-notice surface exists on this path inside the file
  scope (the `ScheduleService` dependencies expose only the node, the wake-up
  store, and the logger), so the surface is the `error` log.
- The 5 s readiness budget and the 5 s / 8 s / 15 s ack windows are unchanged.
- Tests: `drone-gateway/test/schedule-service.test.ts` gains a `tools-injection
retry` block: two unconfirmed attempts then success (ready + attempt count);
  always-unconfirmed (operator failure after the budget); and stop-on-session-
  end. Fake timers are used, and the tests were proved to discriminate (they
  fail when the retry loop is reverted).

# 342 — Retry an unconfirmed tools injection, and make the beacon's pre-approval one-shot

**Status**: Implemented (2026-12-31, branch `fix/verified-defects-2026-12`)

## Context

WS3 covers defects that share one property: a failure that the gateway or the
beacon knows about, and then says nothing useful about.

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

**D6 — the beacon's pre-approval redeem is unguarded, and it is not one-shot.**
`drone-beacon/src/index.ts` calls `await redeemPreApprovalToken(...)` outside any
try/catch, `main()` is invoked bare, and `drone-beacon/src` registers no
`unhandledRejection`/`uncaughtException` handler. A throw at the redeem is an
unhandled rejection that kills the process before `app.listen` — a half-started
beacon, not an error. The redeem also does not exit the process, so the token
file is re-read on every start. `drone-gateway` and `mcp-swarm` already do this
correctly (wrap; exit 1 on failure; print "Pre-approval complete. Exiting.";
return); the beacon is the only consumer that neither guards nor exits.

**D6 — a running beacon holds stale keys.** A one-shot redemption writes three
things: the beacon identity, the TLS identity, and `coordinator-trust.json`. A
beacon service that is already running keeps the old values in memory for its
whole lifetime — there is no reload surface, and the reconnect loop re-announces
the fingerprint on `open` but never re-reads the trust file.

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

**D6 — guard the redeem, make it one-shot, and reload a running beacon.**

1. The redeem is wrapped in try/catch: a throw logs `Pre-approval failed: …` and
   exits 1; success logs `Pre-approval complete. Exiting.` and exits 0. The call
   site then returns, so the beacon never serves after a bootstrap redeem.
2. `main()` installs `process.on('unhandledRejection')` and
   `process.on('uncaughtException')` as its first statements. Each logs and
   exits 1.
3. `parseArgs` gains an `else` that warns on an unknown argument instead of
   dropping it silently. It is not fatal.
4. `reloadCoordinatorTrust()` re-reads the beacon identity, the TLS identity,
   and the pinned coordinator certificate **together**. It runs at the top of
   the beacon's `connect()`, and a `SIGHUP` handler runs it on demand.
5. **Prerequisite — unify the trust state.** The pin lived in two modules
   (`coordinator-trust.ts` and `coordinator-ws.ts`) and was additionally captured
   into two options objects. `coordinator-trust.ts` now owns the pin;
   `coordinator-ws.ts` and the two captured sites read the live
   `getCoordinatorCertPem()`.

   Reloading the pin alone is NOT enough: if the identity was regenerated, a
   stale-key beacon re-registers and receives a `403 public-key mismatch`. The
   reload must cover identity, TLS identity, and pin.

**Operator note:** remove the pre-approval flag from the unit file after the
first successful run. The coordinator burns the token atomically and answers
`409 TOKEN_ALREADY_BURNED`. With the new guard, every later start reads the
token, fails, and exits 1 — a crash-loop instead of a silent untrusted start.

**Rejected for D6's reload:** an HTTP control endpoint (`POST /coordinator/reload`)
and a "wait while I redeem" gate. The race is harmless (the beacon fails and
retries), so the new surface is not justified.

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
- The beacon exits after a bootstrap redeem, so a thrown redemption is now a
  red unit rather than a half-started beacon.
- A running beacon picks up rotated keys on the next (re)connect, and
  immediately on `SIGHUP`. A failed reload is non-fatal at connect time: it is
  logged, the in-memory state is kept, and the next reconnect retries.
- Tests: `drone-gateway/test/schedule-service.test.ts` gains a
  `tools-injection retry` block (two unconfirmed attempts then success; always
  unconfirmed; stop-on-session-end). `drone-beacon/test/pre-approval-guard.test.ts`
  covers exit 1 on a thrown redeem with no `app.listen`, exit 0 and no serve on
  success, the unknown-flag warning, and the process handlers.
  `drone-beacon/test/coordinator-trust-reload.test.ts` covers a rewritten trust
  file picked up on reconnect, a `SIGHUP` reload without a restart, and that the
  pin the WS client uses equals `getCoordinatorCertPem()`. Every test was proved
  to discriminate (it fails when its fix is reverted).

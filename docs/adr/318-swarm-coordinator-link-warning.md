---
tags: [adr, swarm, tui, beacon, coordinator, observability]
related:
  [
    302-https-default-unification.md,
    313-agent-beacon-tls-pinning.md,
    225-swarm-identity-status-fragments.md,
  ]
---

# 318 — Coordinator link warning in the TUI

## Context

When a beacon's link to its coordinator breaks, the agent silently loses
coordinator-scoped personas, skills, macros, fragments, the config underlay,
spawn tools, and the wiki. The beacon logs it. The agent TUI showed nothing.

Three defects made a warning impossible:

1. **No liveness signal.** `coordinator-ws.ts` kept its socket state in module
   variables (`ws`, `stopped`, `attempts`) with no accessor, so nothing outside
   that module could ask whether the link was up.
2. **The trust gate answers a different question.** `isSwarmReady()` combines
   "the coordinator's certificate is pinned" and "the coordinator approved this
   beacon". A pinned, approved beacon whose socket is down still reports ready.
   Reusing it would make the `[SECURITY]` trust warning and the outage warning
   both lie.
3. **No persistent warning surface.** The TUI had a mid panel built for compact
   counters, a hardcoded status-bar string that truncates from the right, and
   one-shot `notice` chat entries that scroll away. None can "stay visible while
   broken and clear when fixed".

A further defect was found while designing the fix: the only startup `/info`
refresh lived inside `connectToBeacon`, which returns early when beacon
registration fails. A beacon that was down from the first second therefore
never populated the agent's cache, so a "beacon unreachable" warning could
never fire at all.

## Decisions

**D1 — Liveness means the reverse-channel WebSocket is open.** `connected` is
true only while the beacon's coordinator reverse-channel socket is open. This is
one long-lived link that retries forever with a 1–30 s backoff, and its state
is unambiguous. It is not the trust gate, and it is not "some outbound HTTP call
succeeded" (which would fire on transient single-request errors).

**D2 — The beacon pushes the state; nothing pulls it.** `coordinator-ws.ts`
calls `setCoordinatorLink({configured, connected})` on start, open, close, stop,
and construction failure. `ws.readyState` is read live so a socket that died
without firing `close` cannot report OPEN. A getter was rejected because
`ws-server.ts` cannot import `coordinator-ws.ts` without creating the cycle
`ws-server → coordinator-ws → routes/context → ws-server`; a push keeps
`beacon-info.ts` a leaf module.

**D3 — The wire types live in `drone-swarm-common`.** `BeaconInfo` and
`CoordinatorLinkStatus` moved there; both the beacon and the agent import them.
The type had been duplicated (`drone-beacon/src/beacon-info.ts` and the agent's
`SwarmBeaconInfo`), and adding a field to two copies drifts in silence: the
agent would read `undefined` with no type error. Only the types moved — the
beacon keeps the module state that holds the value.

**D4 — The status rides `GET /info` and the WS `connected` frame.** No new
route, no new frame type, no new polling loop. Both carriers read the one
`getBeaconInfo()` result, so they cannot disagree. `configured` distinguishes
"no coordinator" from "coordinator down", which the agent otherwise cannot tell
apart.

**D5 — The agent store keeps two timestamps.** `infoObservedAt` records the last
_successful_ `/info`; `infoAttemptedAt` records the last attempt, success or
failure. "Never asked" and "asked and failed" are different states, and
collapsing them either flashes a warning during startup or hides a genuinely
absent beacon forever.

**D6 — A stale cache reports "beacon unreachable" rather than hiding the
warning.** `refreshSwarmInfo` deliberately keeps the previous snapshot when a
fetch fails, so a dead beacon would otherwise leave the last `coordinatorLink`
value on screen indefinitely. Past two refresh intervals (120 s) the coordinator
state is unknown, not healthy, so the beacon alert wins and explains it.

**D7 — A generic alert seam renders in a new `AlertBar` region.**
`StatusAlertProvider` is discovered structurally, exactly as `MidPanelWidget`
is, so any plugin can contribute a warning without the TUI naming it. The bar
sits between the input line and the completion menu, where scrolling chat cannot
push it out of view. Nothing renders before the App mounts, because `App` exists
only after every startup hook and startup task has finished.

**D8 — `startSwarmInfoRefresh` refreshes once immediately.** Without it the
store learns nothing until the first interval elapses, so the "beacon
unreachable" alert could not fire during the window when it matters most.

**D9 — `StatusAlert` lives in `drone-agent/src/tui/types.ts`.** Kept there
rather than in `drone-core`: `MidPanelWidget` already lives there and plugins
already import it, so the alert type follows the established pattern instead of
introducing a second location for TUI-shaped plugin contracts.

**D10 — No grace period.** A warning appears as soon as `connected === false` is
observed. The 60 s `/info` sampling is the only smoothing. Hiding a true fact
behind a timer needs its own state, and an agent restart would reset that state
to a wrong value.

## Consequences

- A coordinator outage is visible in every TUI session on that beacon, and
  clears by itself when the link recovers.
- The `/info` payload gains a `coordinatorLink` field. This is a wire change and
  is backward compatible: a reader that ignores it is unaffected.
- The `# Swarm Status` prompt fragment gains an `(UNREACHABLE …)` suffix on the
  coordinator line, so the model knows coordinator-scoped data can be stale.
- `drone-agent/src/tui/app.tsx` grows past the 750-line soft limit. It is not
  split in this change; the new region is one line of JSX plus one hook call.
- `drone-beacon/test/coordinator-ws.test.ts` asserts the three link transitions,
  and each fails if its matching `publishLinkState()` call site is reverted.

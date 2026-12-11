---
tags: [adr, drone-gateway, scheduling, wakeup, bug-014]
related:
  [
    270-gateway-agent-self-scheduling.md,
    305-gateway-dispatch-error-containment.md,
    319-gateway-adapter-scoped-scheduling.md,
  ]
---

# 321 — Gateway wake-up fire takes an in-flight claim

## Context

The **Wake Tick** (ADR [270](270-gateway-agent-self-scheduling.md)) fires due
wake-ups from a `setInterval(…, 15000)` that is `void`-ed, so two ticks can
overlap. `fireDue()` read the due rows and then `await runWake(w)` for each,
while `runWake()` deleted the row only **after** `await lifecycle.send(...)`
resolved. The order was therefore **read → long await → delete**. A tick that
landed inside a send longer than 15 s re-read the still-present row, captured a
second copy, and queued a second full turn. Deleting the row cannot stop a run
that already holds a copy.

This was measured on `matrix-bard` on 2026-12-11: one row, id `c4d31553-…`, fired
at 20:29:32 / 20:30:10 / 20:30:48 — one fire per turn, not per tick. Each fire
posted to the room, so the user saw duplicate messages. It is invisible in
D6's own instruments: the first run deletes the row, `attempts` never
increments, and nothing logs at warn. **Only the fire count per `wakeupId`
shows it.** The idle-session verification passed clean because a ~10 s turn fits
inside a single tick; the defect needs a turn slower than the tick, which a
passive bot's long "think and work" round produces.

A second defect sits in the same function: if `runWake` threw **after** its
`store.remove` — the only remaining throw site is `await ctx.postMessage(...)` —
the rejection escaped `fireDue`, became an unhandled rejection, and abandoned the
rest of that tick's due list.

## Decision

**D1 — `fireDue` claims a row before `runWake`.** It calls
`store.claim(w.id)` and skips the row when the call returns `false`. A row
another tick already holds is never fired twice.

**D2 — the claim lives in the `ScheduledWakeupStore` closure, in memory only.**
One store is built per adapter (`createScheduledWakeupStore(db, adapterId)`), so
every surface of that adapter shares one claim set. No database column and no
migration: the guard closes a same-process tick overlap, which is the whole
defect. Cross-process duplication is out of scope (one gateway process owns a
conversation's tick).

**D3 — `remove` clears the claim.** A `schedule_cancel` that lands while a row
is claimed must not leave a stale entry in the set. `release` is also exposed
for the normal path.

**D4 — `fireDue` never rejects.** A throw from `runWake` is caught, logged at
`error` with `{ conversationId, wakeupId }`, and the loop continues to the next
row. The claim is released in a `finally` block, so a throw cannot strand a
claim. This removes the unhandled-rejection path.

**D5 — the ADR 270 contracts are unchanged.** The claim set is empty in a new
process, so a row that is still pending after a restart fires again (ADR 270
D5). A resolved send deletes the row; a thrown send keeps it, increments
`attempts`, and drops it after 3 (ADR 270 D6). The claim is released on every
path, so a retried row is immediately re-claimable by the next tick.

## Consequences

- An overlapping tick can no longer fire the same wake-up row twice, so a slow
  turn no longer multiplies posts in the room.
- A `postMessage` failure is contained and logged instead of becoming an
  unhandled rejection that abandons the tick.
- The guard is per-process and per-adapter. Two gateway processes sharing one
  `dataPath` could still race; that configuration is not supported.
- The discriminating test is in
  `drone-gateway/test/persona-assignment-surface.test.ts`
  (`DRONE-GW-BUG-014`): it uses the **real** `createScheduledWakeupStore` over an
  in-memory SQLite database and a deferred `sendMessage` that stays pending
  across two ticks, then asserts one `sendMessage` and one `postMessage`. It
  fails when D1 is reverted. The store unit tests
  (`drone-gateway/test/schedule-store.test.ts`) pin D1–D3; the "clears the claim
  when the row is removed" test fails when D3 is reverted.

## Related

- [270-gateway-agent-self-scheduling](270-gateway-agent-self-scheduling.md) —
  the wake-up feature this hardens; its D5 (restart re-fires) and D6 (resolved =
  triggered) are preserved.
- [305-gateway-dispatch-error-containment](305-gateway-dispatch-error-containment.md)
  — the same containment philosophy, applied to the wake tick.
- [319-gateway-adapter-scoped-scheduling](319-gateway-adapter-scoped-scheduling.md)
  — the per-adapter store this guard is scoped to.

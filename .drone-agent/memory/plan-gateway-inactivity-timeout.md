---
key: plan-gateway-inactivity-timeout
tags:
  - plan
  - drone-gateway
  - lifecycle
  - inactivity-timeout
  - spawn-backend
  - session-restart
  - adr-323
  - beta
created: 2026-12-14T21:57:01.738Z
updated: 2026-12-14T21:57:01.738Z
---

# Plan: Gateway agent inactivity timeout and safe session restart

Status: READY. Branch `rc/beta-1`. Next ADR = 323.

## Summary
A gateway agent on a long task posts `Error: No active session for conversation <room>` to chat, then enters an odd state. Cause: the idle timer is armed at turn END and never cleared at turn START, so it fires mid-turn and kills a live turn. The one-shot retry then fails because a dying old child deletes the NEW session (unguarded `sessions.delete`), so the retry throws `No active session…` and the surface posts it. The killed turn was never snapshotted, so restored context is one turn behind (the "odd state").

Fix: replace the idle timer with an INACTIVITY timer (subagent pattern, ADR 104). Add a hard cap. Identity-guard the session deletes. Add a short restart notice.

## Non-goals
- Coordinator-mode continuity (no activity signal there). Per-sender sessions. Agent's own `Error:` reply path. Snapshot/restore format. The raw `Error:` text after retries are exhausted (keep).

## Locked decisions (D1-D10)
- D1 Inactivity timer: resets on any NDJSON line + on any message; fires after `idleTimeoutMs` of total silence.
- D2 Hard cap: module constant `3_600_000` ms (1h), armed at turn start, never resets, cleared when turn settles. Mirrors subagent `HARD_CAP_MS`.
- D3 Config: reuse `idleTimeoutMs` (surface `config.lifecycle.idleTimeoutMs` ?? gateway-wide), default `300000`, `0` disables. No new key.
- D4 Activity seam: `onActivity(session, cb): () => void` on `SpawnBackend`. Local fires on every parsed stdout line; Coordinator returns a no-op.
- D5 Preemptive expiry: NOT on the lifecycle tail (would queue behind the hung turn). Identity-guards `this.session` before nulling.
- D6 Identity-guarded deletes: every `sessions.delete(key)` deletes only if the map entry is that same session.
- D7 Restart notice: `onRestart?: () => void | Promise<void>` on the lifecycle send options; lifecycle calls it immediately before the retry.
- D8 Notice posting rule: post where a reply of that round would post — active yes; passive only on a mention round; observer never; wake round in every mode.
- D9 Notice text: `the agent restarted; retrying…` (constant in `chat-format.ts`).
- D10 After retries exhausted: post the raw `Error: <msg>` (unchanged).

## Step 1 — onActivity seam
File `drone-gateway/src/spawn-backend.ts`: add to interface after `sendMessage`:
```ts
  onActivity(session: SpawnSession, cb: () => void): () => void;
```
File `drone-gateway/src/local-spawn-backend.ts`:
- Add `activityListeners: Set<() => void>` to `ManagedAgentSession`; init `activityListeners: new Set()` in `startSession`.
- In `handleLine`, after the JSON parse succeeds (after the parse catch), notify:
```ts
    for (const cb of managed.activityListeners) {
      try { cb(); } catch { /* listener errors are non-fatal */ }
    }
```
- Add method:
```ts
  onActivity(session: SpawnSession, cb: () => void): () => void {
    const managed = this.sessions.get(
      this.key(session.conversationId, { adapterId: session.adapterId })
    );
    if (!managed) return () => {};
    managed.activityListeners.add(cb);
    return () => managed.activityListeners.delete(cb);
  }
```
File `drone-gateway/src/coordinator-spawn-backend.ts`: add `onActivity(): () => void { return () => {}; }`.

## Step 2 — inactivity timer (lifecycle.ts)
- Constants: keep `DEFAULT_IDLE_TIMEOUT_MS = 300_000`; add `export const TURN_HARD_CAP_MS = 3_600_000;`
- Fields: replace idle timer with `inactivityTimer`, `hardCapTimer`, `detachActivity`, `inactivityMs` (rename from `idleTimeoutMs`).
- Delete `clearIdleTimer`/`armIdleTimer`/`expireIdle`. Add `resetInactivityTimer`, `clearInactivityTimer`, `armHardCap`, `clearHardCap`, `killSession(reason)`.
- `killSession` is PREEMPTIVE (not on the tail): `if (this.session === session) this.session = null;` then clear timers, detach activity, log, `terminateSession`.
- In `ensureSession`, after `this.session = session;`: subscribe activity (`detachActivity = spawnBackend.onActivity(session, () => this.resetInactivityTimer())`) and `resetInactivityTimer()`.
- `send(text, opts?: LifecycleSendOptions)`: reset inactivity + arm hard cap before each `sendMessage`; clear hard cap + reset inactivity after. In the catch: clear hard cap, `await opts?.onRestart?.()`, terminate, identity-guard null + detach, re-spawn, retry. Forward ONLY `{ systemReminder: opts?.systemReminder }` to the backend.
- `dispose`: clear both timers, detach activity.
- Add `export interface LifecycleSendOptions extends SendMessageOptions { onRestart?: () => void | Promise<void>; }`

## Step 3 — identity-guard deletes (local-spawn-backend.ts)
Change the 3 `this.sessions.delete(key)` sites (child `exit`, child `error`, `terminateSession`) to `if (this.sessions.get(key) === managed) this.sessions.delete(key);`

## Step 4 — restart notice
- `drone-gateway/src/chat-format.ts`: `export const AGENT_RESTART_NOTICE = 'the agent restarted; retrying…';`
- `persona-assignment.ts` `runTurn`: build `sendOpts: LifecycleSendOptions` with `systemReminder` + `onRestart` only when deliverable (`mode==='active' || (mode==='passive' && mentioned)`), posting `AGENT_RESTART_NOTICE` via `ctx.postMessage`. `runWake`: pass `onRestart` unconditionally.

## Step 5 — config comments
Update `idleTimeoutMs` doc comments in `drone-gateway/src/types.ts` (~210) and `drone-gateway/src/surfaces/types.ts` (~39): "inactivity timeout"; resets on activity and on a message; `0` disables.

## Step 6 — docs
- `drone-gateway/CONTEXT.md`: rewrite **Idle Timeout** (line 55) as **Inactivity Timeout** (activity semantics + hard cap). Update **Persona Assignment** (line 34) and **Catch-Up Cadence** (line 68) references.
- New `docs/adr/323-gateway-inactivity-timeout-and-safe-restart.md` (Status: Implemented (2026-12-14), Branch rc/beta-1). Records D1-D10; AMENDS ADR 232 D3 (its "never mid-turn" claim was not honored). Alternatives: separate named watchdog (rejected), fix-timer-without-hang-protection (rejected — a hung turn blocks the conversation tail forever). Files-changed list.
- `docs/adr/index.md`: ADR 323 row as first data row.
- Wiki stub `decisions/323-gateway-inactivity-timeout-and-safe-restart.md` (shape like `decisions/322-...md`).
- Wiki `concepts/spawn-backend.md`: add the `onActivity` seam.

## Step 7 — tests
SWEEP every SpawnBackend fake (adding a required method breaks them). Known: `session-lifecycle.test.ts` (`makeBackend`), `persona-assignment-surface.test.ts` (`makeBackend`), `session-continuity-acceptance.test.ts` (`makeFakeBackend`), `engine.test.ts`, `inject-spawn-once.test.ts`. Add `onActivity: vi.fn(() => () => {})`.
- `session-lifecycle.test.ts`: (a) does not fire while activity keeps arriving; (b) terminates a silent turn after the inactivity timeout; (c) calls onRestart before the retry. Update the 3 existing idle-timer tests.
- `local-spawn-backend.test.ts`: activity listeners fire on every NDJSON line; stale child exit does not clobber a new session.
- `coordinator-spawn-backend.test.ts`: onActivity returns a no-op unsubscribe.
- `persona-assignment-surface.test.ts`: notice posted for active + passive-mention; NOT posted for observer + passive catch-up.

## Dependency order
Step 1 -> Step 2 -> Step 4. Step 3, 5, 6 independent. Step 7 last (but Step 8). Step 1 first (2 and 7 depend on the interface method).

## Validation criteria
1. LSP clean on changed files.
2. `pnpm -r run build` exit 0.
3. `pnpm run typecheck` exit 0.
4. `pnpm run lint` exit 0 (revert unrelated prettier reformats).
5. `pnpm run test` passes; new tests pass.
6. Discriminating: revert Step 3 guard -> "stale child exit" test fails; remove `onRestart` call -> "calls onRestart before the retry" fails; remove activity reset -> "does not fire while activity keeps arriving" fails.
7. Sweep: every SpawnBackend fake has `onActivity`.
8. Search: `AGENT_RESTART_NOTICE`, `onActivity`, `TURN_HARD_CAP_MS` present in expected files.

## Coder notes
- Read before edit; re-read after lint. Verify each write landed. No fixed-tick waits in tests. `idleTimeoutMs` name stays; only its meaning changes.
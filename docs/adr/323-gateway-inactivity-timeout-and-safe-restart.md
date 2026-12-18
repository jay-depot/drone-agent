---
tags:
  [
    decision,
    drone-gateway,
    lifecycle,
    inactivity-timeout,
    spawn-backend,
    session-restart,
    adr,
  ]
related:
  [
    decisions/232-gateway-surface-lifecycle-and-working-dir.md,
    decisions/104-subagent-activity-timeout-and-error-detection.md,
    decisions/238-gateway-per-surface-spawn-backend.md,
    decisions/249-gateway-portable-context-continuity-and-outbound-ledger.md,
  ]
---

# 323: Gateway agent inactivity timeout and safe session restart

**Status**: Implemented (2026-12-14) · **Branch**: `rc/beta-1` · **Plan**: project-memory `plan-gateway-inactivity-timeout`

**Summary**: A gateway agent on a long task posted `Error: No active session for conversation <room>` to chat, then entered an odd state. The idle timer was armed at turn END and never cleared at turn START, so it fired mid-turn and killed a live turn. The one-shot retry then failed because the dying old child deleted the NEW session (an unguarded `sessions.delete`), so the retry threw `No active session…` and the surface posted it. The killed turn was never snapshotted, so the restored context was one turn behind. The idle timer is replaced by an INACTIVITY timer (the subagent pattern) plus a hard cap; the session deletes are identity-guarded; a short restart notice is posted where a reply of that round would post.

## Context

`SessionLifecycle` ([232](232-gateway-surface-lifecycle-and-working-dir.md)) owns a surface's single agent session. Its timer was armed only after a **completed** turn and was never cleared at turn start. A turn that ran longer than `idleTimeoutMs` (default 300000 ms) was therefore killed by the timer left armed after the PREVIOUS turn. `expireIdle` ran directly from the timer callback, off the lifecycle tail, so it raced the in-flight turn.

The one-shot death recovery in `send` terminated the dying session, re-spawned, and resent the same text. `LocalSpawnBackend` deleted the session-map entry from the old child's `exit`/`error` handler **unconditionally** — so the just-spawned replacement was deleted, and the retry's `sendMessage` threw `No active session for conversation …`, which the surface posted to chat in `active` mode.

The in-flight turn was never snapshotted (a snapshot is taken only after a completed round, [249](249-gateway-portable-context-continuity-and-outbound-ledger.md)), so continuity restored to a point one turn behind — the "odd state".

ADR [232](232-gateway-surface-lifecycle-and-working-dir.md) **D3** claimed the idle timer "resets on turn completion (never mid-turn, so a long-running turn cannot trip it)". The code did not honour that claim, because the timer was never cleared at turn start. This ADR amends D3.

## Decision

**D1 — Inactivity timer.** The timer resets on ANY activity: every NDJSON line the backend observes from the agent, and every new message. It fires after `idleTimeoutMs` of TOTAL silence. A turn that keeps making progress is never killed.

**D2 — Hard cap.** A module constant `TURN_HARD_CAP_MS = 3_600_000` (1 h) bounds ONE turn. It is armed at turn start, never resets, and clears when the turn settles. It catches a turn that chatters forever without ever going silent, which D1 alone would not. Mirrors the subagent `HARD_CAP_MS` ([104](104-subagent-activity-timeout-and-error-detection.md)).

**D3 — Config.** Reuse `idleTimeoutMs` (surface `config.lifecycle.idleTimeoutMs` ?? gateway-wide), default `300000`, `0` disables the inactivity timer. No new config key; only the meaning changes (idle → inactivity).

**D4 — Activity seam.** `onActivity(session, cb): () => void` on `SpawnBackend`. `LocalSpawnBackend` fires `cb` on every parsed stdout line; `CoordinatorSpawnBackend` returns a no-op. `SessionLifecycle` subscribes per session and resets its timer.

**D5 — Preemptive expiry.** The kill does NOT run on the lifecycle tail (a hung turn would keep the tail busy and the kill would never run). `killSession` nulls `this.session` BEFORE awaiting the backend terminate, and checks identity first, so a late reply from the doomed turn cannot resurrect it.

**D6 — Identity-guarded deletes.** Every `sessions.delete(key)` in `LocalSpawnBackend` deletes only if the map entry is that same session: `if (this.sessions.get(key) === managed) this.sessions.delete(key)`. A stale child's `exit`/`error` can no longer clobber a newer session under the same key.

**D7 — Restart notice.** `onRestart?: () => void | Promise<void>` on the lifecycle send options; the lifecycle calls it immediately before the retry.

**D8 — Notice posting rule.** The surface posts the notice where a reply of that round would post: `active` yes; `passive` only on a mention round; `observer` never; a wake round in every mode.

**D9 — Notice text.** `the agent restarted; retrying…` (constant `AGENT_RESTART_NOTICE` in `chat-format.ts`).

**D10 — After retries exhausted.** Post the raw `Error: <msg>` (unchanged).

## Alternatives considered

- **A separate named watchdog for hang protection.** Rejected: the inactivity timer is the same mechanism already proven for subagents, and one timer with one config knob is simpler.
- **Fix the idle timer (clear at turn start) without hang protection.** Rejected: a hung turn would block the conversation tail forever. The inactivity timer plus the hard cap bounds both a silent hang and a chattering one.

## Consequences

- A long-running turn is no longer killed mid-flight; a genuinely silent or hung turn is still bounded, by the inactivity timer and the hard cap.
- A restart is visible in chat ("the agent restarted; retrying…"), and a restart can no longer clobber the replacement session, so the posted `No active session…` error stops.
- ADR [232](232-gateway-surface-lifecycle-and-working-dir.md) D3 is amended: the timer is now activity-based and the "never mid-turn" claim is honoured (and the hard cap is the documented bound on a single turn).
- Files changed: `drone-gateway/src/spawn-backend.ts`, `drone-gateway/src/local-spawn-backend.ts`, `drone-gateway/src/coordinator-spawn-backend.ts`, `drone-gateway/src/surfaces/lifecycle.ts`, `drone-gateway/src/surfaces/persona-assignment.ts`, `drone-gateway/src/chat-format.ts`, `drone-gateway/src/types.ts`, `drone-gateway/src/surfaces/types.ts`, and their tests.
- Living docs updated: `drone-gateway/CONTEXT.md` (**Inactivity Timeout**, new **Hard Cap**, **Persona Assignment**, **Catch-Up**), wiki `concepts/spawn-backend.md`.
- Tests discriminate: reverting D6 fails the stale-child-exit test; removing the `onRestart` call fails the "calls onRestart before the retry" test; removing the activity reset fails the "does not fire while activity keeps arriving" test.

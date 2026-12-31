DEFECT: D7 / D07-gateway-idle-timer
PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619 (branch fix/tui-markdown-tables)
CLAIM: the gateway idle timer arms at turn end and never clears at turn start; a long turn is killed mid-flight; the dying child deletes the new session; restored context is one turn stale.
SOURCE: wiki `drone-gateway-mid-turn-idle-kill` (coordinator scope)
CLAIM DATE: 2026-12-14 (page updated 2026-12-14T22:43:48Z; status "DIAGNOSED + DESIGNED, NOT IMPLEMENTED")
ANCHOR: drone-gateway/src/surfaces/lifecycle.ts (re-derived: the timer is now `resetInactivityTimer` :111,
armed at turn START :217 and at turn END :225; `killSession` :156-175; `armHardCap` :134).
Activity seam drone-gateway/src/spawn-backend.ts:71, local-spawn-backend.ts:343-350, coordinator-spawn-backend.ts:149.
The old unconditional delete sites are now guarded: local-spawn-backend.ts:162, :170, :400.
INSTRUMENT: Symbol searches over drone-gateway/src for `idleTimeout`, `expireIdle`, `setTimeout`, `idle`, `armIdleTimer`,
`clearIdleTimer`, `sessions.delete`; full read of drone-gateway/src/surfaces/lifecycle.ts (299 lines);
read of docs/adr/323-gateway-inactivity-timeout-and-safe-restart.md (Status: Implemented 2026-12-14);
`rg -n "sessions.delete|sessions.get" drone-gateway/src/local-spawn-backend.ts`.
READING: The diagnosis's mechanism NO LONGER HOLDS. There is no `expireIdle`, no `armIdleTimer`, no `clearIdleTimer`
(the page's own re-confirmation grep is DEAD — 0 hits — see NOTES).
The timer is renamed and redesigned:
lifecycle.ts:111-121 `private resetInactivityTimer()` — clears then re-arms `setTimeout(..., this.inactivityMs)`;
comment (:106-109): "fires only after `inactivityMs` of TOTAL silence: every activity signal (an NDJSON line
from the child, or a new message) calls this again, so a turn that keeps making progress is never killed."
ARMED AT TURN START: lifecycle.ts:217 `this.resetInactivityTimer();` immediately before `sendMessage` (:219),
inside `send`'s try — i.e. at the start of a turn, not only at end.
RESET ON ACTIVITY: lifecycle.ts:76-78 subscribes `onActivity(session, () => this.resetInactivityTimer())`.
ARMED AFTER TURN END too: :225.
HARD CAP: lifecycle.ts:10 `export const TURN_HARD_CAP_MS = 3_600_000;` armed per turn (:218, :246), never reset.
IDENTITY-GUARDED DELETES (the "dying child deletes the new session" half): local-spawn-backend.ts:162 and :170
`if (this.sessions.get(key) === managed) this.sessions.delete(key);` with the comment at :160-161
"Only remove the map entry if it still points at THIS session: a restarted session may already own the key
(BUG-010 stale-child clobber)." Third site guarded at :400.
The stale-context consequence is a direct consequence of the kill; with no mid-turn kill, the turn completes and
snapshots normally (lifecycle.snapshot() :265-283 runs after every completed `send`).
VERDICT: FIXED
EVIDENCE: docs/adr/323-gateway-inactivity-timeout-and-safe-restart.md — "**Status**: Implemented (2026-12-14) · **Branch**: `rc/beta-1`";
Summary: "The idle timer is replaced by an INACTIVITY timer (the subagent pattern) plus a hard cap; the session deletes are identity-guarded".
drone-gateway/src/surfaces/lifecycle.ts:217 — `this.resetInactivityTimer();` (turn-start arm)
drone-gateway/src/surfaces/lifecycle.ts:76-78 — `this.detachActivity = this.opts.ctx.spawnBackend.onActivity(session, () => this.resetInactivityTimer());`
drone-gateway/src/local-spawn-backend.ts:162 — `if (this.sessions.get(key) === managed) this.sessions.delete(key);`
FIX INPUTS: (none — defect closed. For reference: the fix landed as ADR 323, branch rc/beta-1, 2026-12-14, changing
spawn-backend.ts, local-spawn-backend.ts, coordinator-spawn-backend.ts, surfaces/lifecycle.ts,
surfaces/persona-assignment.ts, chat-format.ts, types.ts, surfaces/types.ts.)
NOTES: THE DEAD GREP: `armIdleTimer`/`clearIdleTimer` return 0 hits because the code was renamed to
`resetInactivityTimer`/`clearInactivityTimer`. An empty grep here does NOT mean "fixed" by absence — it means
the symbol was renamed. FIXED is concluded from the positive existence of a clear-at-turn-start (the turn-start
`resetInactivityTimer()` at :217) plus the identity guards, not from the empty grep.
TIMING vs the claim date: the claim is dated 2026-12-14 and ADR 323 is also 2026-12-14 — the diagnosis and the
fix are the same day; the wiki page was never updated to record implementation (it still reads "NOT IMPLEMENTED").
The page's "if resuming this" note asked exactly the question answered here: "is there any clearIdleTimer/armIdleTimer
call from the turn-start path?" — under the new names, yes (:217).
Residual open question (not part of this defect): the fix trades mid-turn kills for the hard cap (1 h) and an
inactivity window; a turn that chatters for > 1 h still dies. That is by design (D2).

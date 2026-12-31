DEFECT: D9 / abnormal-agent-exit-is-unreported-and-unreaped
COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619 (branch fix/tui-markdown-tables)
CLAIM: (a) deregistration runs ONLY from the graceful `onShutdown` hook, so an abnormal exit is never announced; (b) the affected launch mode installs NO signal handler — the `--once` JSON path has none; (c) `agent_sessions` rows are write-once with NO reaper, so dead agents look `connected` forever (memory: 937 stale rows vs ~8 live sockets).
SOURCE: wiki `abnormal-agent-exit-is-unreported-and-unreaped` (coordinator, bug report 2026-11-26)
CLAIM DATE: 2026-11-26 (report written 2026-11-26T17:43Z; wiki updated 2026-11-26T21:34Z)
ANCHOR (re-derived by symbol search):
(a) agent announce path: drone-agent/src/plugins/swarm/heartbeat.ts:49 (`hooks.onShutdown`) → DELETE at :69
(b) signal sites: drone-agent/src/interactive.ts:104 (`installSignalHandlers`), call sites 257 / 347 / 605 / 650
(c) beacon table+reaper: drone-beacon/src/db/agents.ts, agent-reaper.ts, agent-removal.ts, routes/agents.ts
coordinator reaper: drone-coordinator/src/db/swarm-sessions.ts:210 `markStrandedProcessingSessions`
INSTRUMENT: (a,b) rg "installSignalHandlers\(|process\.(on|once)\(['\"]SIG" drone-agent/src + read interactive.ts / heartbeat.ts / index.tsx
(c) read drone-beacon/src/{db/agents.ts,agent-reaper.ts,agent-removal.ts,routes/agents.ts,spawn-reconcile.ts} and drone-coordinator/src/{db/swarm-sessions.ts,index.ts}
(d) sqlite3 (read-only) against ~/.drone-beacon/drone-beacon.db + ps for the live beacon process
READING: (a) heartbeat.ts:49 registers the only agent-side DELETE. (b) interactive.ts:257 IS `installSignalHandlers` inside `runJsonMode` — the `--once --output-json` path installs handlers. Four `installSignalHandlers` call sites (257,347,605,650). (c) agent-reaper.ts reaps; coordinator index.ts:703 reaps. (d) live: 4 rows, all `connected`, newest lastActivity 3.3 s old.
VERDICT: PARTIAL — (a) PRESENT (agent-side) but exclusivity ABSENT; (b) ABSENT (now fixed); (c) ABSENT (now fixed).

EVIDENCE:

(a) Agent-side announcement — PRESENT, but no longer the ONLY path (sub-claim literal wording is now false). - drone-agent/src/plugins/swarm/heartbeat.ts:49-72 — the agent's only self-deregistration:
"ctx.registration.hooks.onShutdown(" (:49)
"await ctx.fetch(`${ctx.baseUrl}/sync/sessions/${ctx.sessionId}`, { method: 'DELETE' }" (:62-64)
"await ctx.fetch(`${ctx.baseUrl}/agents/${ctx.sessionId}`, { method: 'DELETE' }" (:69-70) - So an agent that is killed abnormally still never announces itself — that part HOLDS. - BUT "deregistration runs ONLY from the graceful onShutdown hook" is FALSE at this commit: the beacon
reaper removes rows independent of the agent (see (c)). deregistration is no longer graceful-only.

(b) `--once` JSON signal handler — ABSENT (claim is stale; the fix landed). - drone-agent/src/interactive.ts:257-259, inside `runJsonMode` (def :154):
"const removeSignalHandlers = installSignalHandlers(() => {" / "runtime?.cancelCurrentRequest?.();"
with the comment at :255 "control returns to main(), which runs onShutdown one time." - All four run modes now install handlers: runJsonMode :257, runJsonListenMode :347,
runSwarmListenMode :605, runInteractiveLoop :650. Memory's "THREE sites" is doubly stale: the raw
`process.once('SIGTERM'/'SIGINT')` lines were collapsed into ONE shared helper
(interactive.ts:105-106), leaving TWO raw lines but FOUR call sites (the shared helper is ADR 282 D7). - No global `process.on('exit')`/`uncaughtException` net exists in drone-agent/src (rg: NONE FOUND) —
this part of the claim still holds, and ADR 282 D8 says it is deliberate.

(c) Beacon/coordinator reapers — ABSENT (both reapers exist and run). - Beacon reaper present: drone-beacon/src/agent-reaper.ts — `reapStaleAgents` (:15) calls the shared
`removeAgent` (:29, imported :4); `startAgentReaper` (:42) with `AGENT_REAP_INTERVAL_MS = 60_000` (:8),
interval `unref`'d. Wired live at drone-beacon/src/index.ts:576 "startAgentReaper();". - One removal path: drone-beacon/src/agent-removal.ts:16-19 "This is the one path that removes an agent.
The `DELETE /agents/:id` route and the stale-agent reaper both call it." — `db.unregisterAgent` (:27),
coordinator `endSession` (:31-33), `agent.disconnected` event log (:35). - Reachability rule: drone-beacon/src/agent-reaper.ts:22 `isSpawnReachable` shared with boot reconcile;
drone-beacon/src/spawn-reconcile.ts:11 "HEARTBEAT_GRACE_MS = 45_000". - Heartbeat is an upsert (needed so a reaped live agent can reappear): drone-beacon/src/db/agents.ts:59
`heartbeatAgent` — ":59-63 ... const updated = updateAgentActivity(...); if (updated) return updated;
return registerAgent({ id, personaId });". - `GET /agents` now derives liveness from the socket map: drone-beacon/src/routes/agents.ts:20
"function withLiveness(agent)" → `isAgentConnected(agent.id)`; :77 "db.listAgents().map(withLiveness)".
This is the beacon-design step 1-11 item, present. - Coordinator reaper present: drone-coordinator/src/db/swarm-sessions.ts:210 `markStrandedProcessingSessions`
(SELECT "WHERE status = 'processing' AND COALESCE(status_changed_at, updatedAt) < ?"), wired at
drone-coordinator/src/index.ts:703 "markStrandedProcessingSessions(60 * 60 * 1000);" inside the hourly
sweep. The old `getStaleSessions` is still `status = 'active'` only (swarm-sessions.ts:365) — unchanged,
as the claim said; the new function covers the `processing` gap it missed.

(d) LIVE comparison (this host). - Agent rows now: 4 (NOT 937). Command: `sqlite3 "file:$HOME/.drone-beacon/drone-beacon.db?mode=ro" 'SELECT count(*) FROM agent_sessions;'` → `4`. - All 4 are `connected` and freshly heartbeated: rows `agent-1798757534494` (orchestrate, age 3.3 s) and
three `worker` rows (ages ~16.5 s) — every row inside the 45 s grace window. - Live beacon process: `ps`: `drone-beacon --port 3457 ... --id ambicatus` (running since Dec30). - The event log corroborates the reaper: 1923 `agent.connected` vs 1913 `agent.disconnected` events;
newest disconnects include `agent-1798741127212` (durationMs 6,651,524) and `agent-1798663080047`
(durationMs 76,090,094 = 21 days) — long-dead agents were removed. - Live socket count: CANNOT-VERIFY read-only. The socket map `getConnectedAgents()`
(drone-beacon/src/ws-server.ts:89) is in-process; there is no read-only CLI/endpoint to enumerate it.
Exact command for a later run (needs the REST surface, may require auth): `curl -s http://127.0.0.1:3457/agents`.
Proxy reading used here: 4 rows all heartbeated within 45 s ⇒ no stale-vs-live gap at the current count.

FIX INPUTS: Fix is already in place — ADR 282 `docs/adr/282-stale-agent-reaping-and-abnormal-exit.md`
(indexed `docs/adr/index.md:63`), plus `docs/agents/swarm-plugin.md:130` ("stale-agent reaper
has deleted it, so a live agent whose row was reaped ..."). Tests: `drone-beacon/test/agent-reaper.test.ts`
(new), `drone-beacon/test/db.test.ts`, `drone-coordinator/test/db.test.ts`, `drone-agent/test/json-mode-signal.test.ts`.
Residual facts for any follow-up: the agent's own self-announce is still onShutdown-only
(heartbeat.ts:49), so SIGKILL/V8-abort is covered ONLY by the beacon reaper (≤60 s interval +
45 s grace), by design (ADR 282 D6/D8). If a stricter agent-side net is ever wanted, note
ADR 282 D8 explicitly rejects `process.on('exit')`/`uncaughtException`.

NOTES: - Two directions of drift: (b) and (c) are now FALSE (fixed), while (a) is only HALF false —
the agent still cannot announce an abnormal exit itself, but the beacon no longer depends on
the agent to do so. - The wiki page itself already flags this: "STATUS — fix designed and partially executed
2026-11-26 ... executed as steps 1-11 on branch `fix/stale-agent-sessions`." The pinned
branch here is fix/tui-markdown-tables, which carries those changes. - The memory's cited line numbers no longer resolve (e.g. heartbeat.ts:42 for the hook, index.tsx:592
for onShutdown); the symbols moved (heartbeat.ts:49, index.tsx:617). Confirms rule 2 — anchors
had to be re-derived by symbol. - Surprise: the live table dropped from 937 rows to 4 — direct evidence the reaper shipped AND runs,
not merely that it exists in source. - The 937/~8 figures are readings of 2026-11-26 state, not properties of the code; only the
structural claim (b)/(c) was falsifiable, and it is now false.

DEFECT: D5 / D05-injection-ack
PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619 (branch fix/tui-markdown-tables)
CLAIM: `registerSession` gates on `injectTools` returning `{applied:true}`; it never gets it; every `schedule_*` call returns HTTP 200 and writes nothing (54 unconfirmed, 0 confirmed since 2026-12-13).
SOURCE: wiki `extension-injection-ack-never-fires-in-production` (coordinator scope)
CLAIM DATE: 2026-12-31 (page created 2026-12-31T21:28:27Z; correcting page `extension-injection-ack-design`)
ANCHOR: drone-gateway/src/schedule/service.ts:64-108 (registerSession); the gate at :84-96; the waiter
sites drone-beacon/src/routes/extension-handlers.ts:71-88, drone-swarm-common/src/extension-server.ts:507-525,
drone-coordinator/src/beacon-ws.ts:200-243; the table drone-gateway/src/store/gateway-state-store.ts:192-200.
INSTRUMENT: Read (a) drone-gateway/src/schedule/service.ts, (b) drone-gateway/src/extension-node.ts:115-127,
(c) drone-beacon/src/routes/extension-handlers.ts:47-95, (d) drone-swarm-common/src/extension-server.ts:144-157,
:385-402, :507-525, (e) drone-coordinator/src/beacon-ws.ts:186-243, :465-495,
(f) drone-gateway/src/store/gateway-state-store.ts:190-205. Symbol searches:
`rg -n "injectTools"`, `rg -n "awaitInjectionAck|INJECT_ACK|applied"`, `rg -n "scheduled_wakeups"`.
READING: GATE STILL FAILS ONCE, AND THERE IS NO RETRY. service.ts:79-102:
`node.injectTools({...}).then(({ applied }) => { if (!applied) { this.deps.logger.warn('scheduling: tools injection unconfirmed; session not registered', { sessionId: snapshot.sessionId }); return; } this.sessions.set(...) })`
The registration at :97 is INSIDE `if (applied)`. The `.catch` at :99-102 swallows and does not retry.
`registerSession` is called exactly once per session (engine.ts:166, on `sessionStarted`); `unregisterSession`
(:110-112) only deletes. No backoff, no re-attempt anywhere.
WAITER ARMED BEFORE WRITE (both hops):
beacon extension-handlers.ts:74-83 — comment "Arm the waiter BEFORE relaying"; `const ackPromise = ... wsServer.awaitInjectionAck(injectionId, INJECTION_ACK_TIMEOUT_MS)` at :76 precedes `sendInjection(...)` at :78.
SDK extension-server.ts:517-518 — `pendingInjectAcks.set(id, settle)` precedes `send({type:'inject',...})`.
THREE TIMEOUTS CONFIRMED:
beacon 5000ms: extension-handlers.ts:52 `const INJECTION_ACK_TIMEOUT_MS = 5000;`
coordinator 15000ms: beacon-ws.ts:477 `timeoutMs = 15000` (sendBeaconCommand default)
SDK 8000ms: extension-server.ts:149 `const INJECT_ACK_TIMEOUT_MS = 8000;` (comment: "Deliberately longer than the beacon's own ack window so that the beacon's answer normally wins the race").
FAILURE IS A LOG LINE, NOT AN ERROR: an unconfirmed injection still resolves the tool call, and the
`schedule_*` invoke path (service.ts:127-167) returns `{ok:false,status:400,body:{error:'unknown session'}}`
for an unregistered session — the gateway reports HTTP 200 (extension-node) and writes nothing.
Live half NOT run: this host has no `~/.drone-gateway`.
VERDICT: CONFIRMED-OPEN
EVIDENCE: drone-gateway/src/schedule/service.ts:90-97 — `if (!applied) { this.deps.logger.warn('scheduling: tools injection unconfirmed; session not registered', ...); return; } this.sessions.set(snapshot.sessionId, { adapterId, conversationId });`
drone-beacon/src/routes/extension-handlers.ts:52 — `const INJECTION_ACK_TIMEOUT_MS = 5000;`
drone-swarm-common/src/extension-server.ts:149 — `const INJECT_ACK_TIMEOUT_MS = 8000;`
drone-coordinator/src/beacon-ws.ts:477 — `timeoutMs = 15000`
drone-gateway/src/extension-node.ts:124-126 — `async injectTools(...): Promise<{applied:boolean}> { if (!this.node) return { applied: false }; return this.node.injectTools(input); }`
Design of record: docs/adr/325-swarm-tool-injection-ack.md, Status: Implemented (2026-12-13); changelog commit d77e3c3.
FIX INPUTS: (1) service.ts:64-108 has a single-shot gate with no retry. The honest fix is a bounded backoff re-attempt of
`injectTools` for the session (the page's own "Fix directions", mirroring `onSessionRecycle` re-injection).
(2) The gate resolves `applied:false` whenever the ack misses the window (beacon 5000 / SDK 8000 / coordinator 15000),
and a cold agent at spawn has not yet connected — so a fresh session fails on the first (only) try.
(3) `injectTools` returns `{applied:false}` (not a throw) when the node is absent, so the failure is silent.
(4) No retry exists on any hop; `catch` at service.ts:99-102 is empty.
NOTES: Line-number drift from memory: the warn is at :92 (memory said :92 — matches), `scheduled_wakeups` INSERT is at
gateway-state-store.ts:197 (memory said :198 — off by one, D6 of ADR 319 added the `adapter_id` column). Anchor
re-derived by symbol search as instructed; line numbers held.
The claim's mechanism ("waiter armed before write") is CONFIRMED CORRECT in code — that part of the design is not
the bug. The bug is the absence of retry plus a startup race, exactly as the page states.
CANNOT-VERIFY the LIVE counts (54 / 0) here: no `~/.drone-gateway`. Commands for a later run on the gateway host:
`sqlite3 ~/.drone-gateway/adapters/*/data/gateway.sqlite 'SELECT count(*) FROM scheduled_wakeups;'`
`grep -c 'tools injection unconfirmed' ~/.drone-gateway/gateway.log`

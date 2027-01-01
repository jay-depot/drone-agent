---
key: plan-fix-verified-defect-batch
tags:
  - plan
  - defects
  - fix
  - orchestration
  - drone-agent
  - drone-coordinator
  - drone-beacon
  - drone-gateway
  - drone-swarm
created: 2027-01-01T00:13:07.387Z
updated: 2027-01-01T00:13:07.387Z
---

# Plan — Fix the verified defect batch (10 defects, 12 decisions)

STATUS: ready for execution by an orchestrator. Base commit `973128c0e8a4b7b24897cbeb69305f0f19421619`. Branch `fix/verified-defects-2026-12`.

DECISION SOURCE: `.drone-agent/verification/DECISIONS.md` (DEC-A..DEC-M). EVIDENCE: `.drone-agent/verification/D01-*.md`..D18-*.md and SUMMARY.md.

LANGUAGE: all new text in ASD-STE100 Simplified Technical English.

## Global rules (every step)
1. Read the DEC-* entry for your defect first.
2. Re-derive anchors by SYMBOL search (line numbers move).
3. Verify each write: read the file back and search for the new text.
4. Prove each test discriminates: break the fix, show the test fails, restore, show it passes.
5. TUI tests: poll for content, never a fixed-tick barrier.
6. `pnpm run lint` reformats the whole repo. Re-read files before editing again.
7. Core stays minimal. No config key that nothing reads. No dead code.

## Workstreams

### WS0 — Close tracking entries (coder, NO CODE)
Defects D7,D9,D10,D11,D13,D14,D17,D18 (already fixed or by design).
- Update /home/unleet/Obsidian/drone-agent-project/bugs.md: set Status Fixed/By design + ADR/commit link.
- Add dated notes at the top of: `cli-flag-loses-to-config-file-in-drone-agent` (FIXED/ADR 315), `drone-gateway-mid-turn-idle-kill` (FIXED/ADR 323), `drone-agent-persona-frontmatter-single-parser-bug-008` (FIXED), `beacon-presents-self-signed-localhost-cert` (CHANGED-SHAPE), `drone-agent-defect-verification-ledger-2026-12-31` (superseded).
- No source changes.

### WS1 — Tool result honesty (D1, D2, D16) — DEC-F, DEC-G, DEC-E — ADR 340 — pkg drone-agent

WS1a D1 (unify partial-apply):
- `drone-agent/src/shared/patch-applier/edit-body.ts`: add `appliedHunks`+`failedHunks` to the `applied` case of `EditBodyOutcome`; set from `result.appliedHunks.length` / `result.errors.length`.
- Add shared `formatEditToolResult(outcome, extra)`:
  - none-applied -> `{success:false, partial:false, ...extra, error}`
  - applied -> `{success:true, partial:(partialFailureMessage!==undefined), appliedHunks, failedHunks, diff, summary, ...(partial?{error}:{}) , ...extra}`
- Use it in `plugins/memory/index.ts`, `plugins/notepad.ts`, `plugins/swarm/tools-wiki.ts` (keep the write, keep diff+summary).
- `plugins/file.ts` `file__apply_diff`: partial path must NOT throw; return `formatEditToolResult({status:'applied', value, diff, summary, appliedHunks, failedHunks, partialFailureMessage}, {path:filePath})`. Full success: keep the plain diff string. Zero applied: throw as today. Keep `FileApplyDiffBlock` rendering both.
- Tests: two-hunk diff (1 ok, 1 fail) for memory/notepad/wiki/file -> assert `partial:true`, counts, diff, summary, and the write landed.

WS1b D2 (glob anchored to path):
- `plugins/search/index.ts` `handleRegexSearch`: run with `{ cwd: searchPath }`, root arg `.`, and `--` before the pattern. Same for the `grep` fallback (`--include=`, `--`).
- Resolve reported paths: `path.resolve(searchPath, match[1])` (rg prints `./x.ts` under cwd mode). `rg` has no `--absolute-path` here.
- Update the `glob` schema description to state the anchor.
- Keep `search__files` / `parseSearchFilesArgs` consistent.
- Test: `/tmp` tree `sub/dir/x.ts`, `path`=root, `glob='sub/dir/**/*.ts'` -> 1 match (old code: 0).

WS1c D16 (parameter name + discriminating error):
- `plugins/file.ts`: name the parameter `patch` plainly in the tool description and the `patch` property description.
- Guard: if `input.patch` missing, look for aliases (`diff`,`changes`,`content`,`patchText`,`patchContent`); if found, throw "the diff must be under the parameter named `patch`. You passed `<k>`." Else the current message with "the parameter named `patch`".
- No `diff` alias accepted. Keep `required:['path','patch']`.
- Tests for both messages; fail on old code.

### WS2 — Extension protocol (D3, D4) — DEC-H, DEC-I — ADR 341 — pkgs drone-coordinator, drone-swarm-common (SAME FILE `beacon-ws.ts`; ship together)

WS2a D3: in `handleManifestFrame` (`drone-coordinator/src/beacon-ws.ts`), on version mismatch send `{type:'error', code:'PROTOCOL_VERSION_MISMATCH', message:reason}` then `conn.ws.close(4003, reason)`. Client (`drone-swarm-common/src/extension-server.ts`): add an inbound `error` branch; treat close code 4003 as TERMINAL (no reconnect).
Tests: coordinator emits error frame + 4003 close; client does not reconnect on 4003.

WS2b D4: add `isCapabilityCallableBy(capability, caller)` in `drone-core/src/extension-types.ts` (`caller !== 'agent' || capability.exposed !== 'ui'`), export from drone-core index. Use it to DROP `ui`-tier selections in `resolveToolSelections` (beacon-ws.ts) and to keep the 403 in `routes/extensions.ts` (replace the inline check).
Tests: ui-tier selection absent from the agent tool list; invoke still 403.
NOTE: `pnpm -r run build` before trusting LSP (drone-core resolves from dist/).

### WS3 — Injection + beacon enrolment (D5, D6) — DEC-J, DEC-K, DEC-L — ADR 342 — pkgs drone-gateway, drone-beacon, drone-swarm-common

WS3a D5: `drone-gateway/src/schedule/constants.ts` add `INJECT_RETRY_DELAYS_MS = [250,500,1000,2000]`. `schedule/service.ts` `registerSession`: retry `injectTools` on `applied:false` per the delays; stop on success/session-end/budget; track a PENDING state so `isReady()` reports ready|pending|absent (not absent while pending); on exhaustion log warn AND surface. Do not increase the 5–8s ack cost.
Tests: false,false,true -> ready + retry count; always-false -> operator-visible failure.

WS3b D6: `drone-beacon/src/index.ts` wrap the redeem in try/catch -> `process.exit(1)` on error; on success log "Pre-approval complete. Exiting." and `process.exit(0)`. Add `process.on('unhandledRejection')` and `process.on('uncaughtException')` (log + exit 1). Fix `parseArgs` to warn on an unknown argument.
(Operator must remove the flag from the unit after first run; document in ADR.)

WS3c D6 reload (depends WS3b): FIRST unify the duplicated trust state — the pin lives in TWO modules (`coordinator-trust.ts` and `coordinator-ws.ts`); make one own it; re-arm the two captured pins (coordinator client, outbox flusher). Add `reloadCoordinatorTrust()` reading identity + TLS identity + `coordinator-trust.json`. Call it at the top of `connect()` (`coordinator-ws.ts`) and add a `process.on('SIGHUP')` handler in `index.ts`.
Tests: changed trust file picked up on next connect; SIGHUP reload without restart.
OUT OF SCOPE: HTTP reload endpoint / "wait while I redeem" gate (DEC-L rejects).

### WS4 — Event identity + MCP allowlist (D12, D8) — DEC-M, DEC-A — ADR 343 — pkgs drone-coordinator, drone-coordinator-ui, drone-agent

WS4a D12: `drone-coordinator/src/ws-pubsub.ts` `publishEvent` accepts optional `id`; payload gains `id: event.id ?? randomUUID()` (import from `node:crypto`). Add `id: string` to `WsEventMessage` in `drone-coordinator-ui/src/lib/types.ts`. `session-detail.tsx`: use `eventMsg.id` and append only when unseen (`prev.some(e=>e.id===eventMsg.id) ? prev : [...prev, ...]`); REST `setEvents(data)` stays the baseline. 31 `publishMutationEvent` sites need no change unless they hold a row id.
Tests: duplicate id does not duplicate; new id appends.

WS4b D8: `drone-agent/src/plugins/mcp/index.ts` — apply the per-server `allowedTools` so an excluded tool NEVER appears in `runtime__list_tools` and cannot be mounted; keep `filteredToolCount` as the honest hidden count; make `mcp__server_status`'s meaning clear.
Test: `allowedTools:['a']` with tools a,b -> b absent + unmountable + 1 hidden.

### WS5 — drone-swarm --beacon dialect (D15) — DEC-B — ADR 344 — pkg drone-swarm (+ drone-beacon read). Do NOT run with WS3.

- `drone-swarm/src/client.ts` `listSessions`: for `target==='beacon'` call `GET /sessions` (not `/sync/sessions`). Keep `getSessionTranscript` (`GET /sessions/:id/transcript`).
- For `target==='beacon'`, `log`,`get`,`process`,`processed`,`archive`,`restore` must throw a clear message BEFORE the HTTP call: "The beacon is a read-through. Use --coordinator for session log, get, process, processed, archive, and restore." Non-zero exit, stderr.
- Tests: route-set equals what the beacon serves; each verb prints the clear message. Live test via `bin/drone-swarm` (NOT `dist/index.js`), redirect to files (a pipe hides the exit code).

## Order

- Phase 0: WS0.
- Phase 1 (parallel, no file conflicts): WS1, WS2, WS4.
- Phase 2 (serial, beacon shared): WS3a + WS3b -> WS5 -> WS3c.
- Final: whole-project gate.

## Validation criteria (ALL must pass)

Per workstream: LSP clean; `pnpm run typecheck` 0; `pnpm -r run build` 0; `pnpm run lint` 0; `pnpm run test` 0; every new test proved to discriminate (fails on revert); no source change outside the workstream file list.

Whole project (last): all four gates 0 on the full tree; check `git status` after lint and revert any Prettier reflow not ours; fast suite passes (record file+test counts); ADRs 340–344 exist with `docs/adr/index.md` rows; one wiki stub per ADR; re-read this plan and confirm each workstream matches its decision; committed on `fix/verified-defects-2026-12` including `.drone-agent`; every fixed defect's tracking entry closed.

## Out of scope
D14 coordinator path (ADR 326); D9 residual global net (ADR 282 D8); `minProtocol` field; `diff` alias for `patch`; the beacon HTTP reload endpoint; the headerless-hunk collapse (ADR 265/266); any D10 code change (description only).

## Deferred live checks
- D5 (gateway host): `sqlite3 ~/.drone-gateway/adapters/*/data/gateway.sqlite 'SELECT count(*) FROM scheduled_wakeups;'` and `grep -c 'tools injection unconfirmed' ~/.drone-gateway/gateway.log`.
- D9(d) (beacon host): `curl -s http://127.0.0.1:3457/agents`.

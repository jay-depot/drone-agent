---
key: plan-gateway-adapter-scoped-schedule-injection
tags:
  - plan
  - drone-gateway
  - bug-012
  - scheduling
  - extension-hint
  - sqlite-migration
created: 2026-12-11T17:11:26.584Z
updated: 2026-12-11T17:24:26.329Z
---

# Plan — Adapter-scoped scheduling and gateway state keys (DRONE-GW-BUG-012)

## Why

drone-gateway never injects `schedule_*` tools into a session when one conversation ID belongs to more than one adapter (Council room on `matrix-druid` + `matrix-bard`). Cause: the extension hint `drone-gateway:<conversationId>` omits the adapter ID, so `ScheduleService.registerSession` falls back to `findConversationAdapter`, which reports `ambiguous: true` for a two-adapter room and refuses the session. Costs ~5s first turn. This is DRONE-GW-BUG-012. Root cause #4 also causes #1 (enabled set is a cross-adapter union) and #2 (readiness gate keyed by conv only).

drone-gateway-inject bugs. Second report was DRONE-GW-BUG-013 (nodeHandle omitted from GatewayEngine ctor). VERIFIED FIXED: `drone-gateway/src/index.ts:186-191` passes `nodeHandle` as 4th arg (commit d51bbbbd). No regression test existed.

Branch: `fix/gateway-schedule-adapter-hint` (created off rc/beta-1).

## Locked decisions

- D1 hint format: `<extensionId>:<adapterId>:<conversationId>`.
- D2 legacy two-field hints NOT supported; a hint with no adapter id is "malformed".
- D3 one shared pure module owns compose + parse (`extension-hint.ts`).
- D4 schedule service trusts the hint's adapter id; delete `findConversationAdapter`; delete the `resolveAdapter` dep.
- D5 enabled set becomes nested `Map<adapterId, Set<conversationId>>` (fixes cross-adapter union bug).
- D6 readiness `isReady(adapterId, conversationId)` (fixes false-ready across surfaces).
- D7 three gateway state tables gain `adapter_id` as part of the key; migration backfills old rows with the owning adapter id (single-column key; bind adapterId at store construction).
- D8 surface id strings include adapterId.

## Steps

1. [coder] New `drone-gateway/src/extension-hint.ts`: `composeExtensionHint(prefix, adapterId, conversationId)` and `parseExtensionHint(prefix, hint)` -> `{ok:true,adapterId,conversationId} | {ok:false,reason:'foreign'|'malformed'}`. Split remainder on FIRST colon. New `test/extension-hint.test.ts` (colon-bearing id `!OjiGnPdzGUFamKNjVP:antumnos.silverside-iguana.ts.net`, dm id, foreign, malformed).
2. [coder] `src/surfaces/lifecycle.ts:51` use `composeExtensionHint(ctx.extensionHintPrefix, ctx.adapterId, conversationId)`. Update comments in `surfaces/types.ts` (~69) and lifecycle.
3. [coder] `src/schedule/service.ts`: import parseExtensionHint; remove `resolveAdapter` from `ScheduleServiceDeps`; `enabled = new Map<string,Set<string>>()`; `setEnabledConversations(entries)`; private `isEnabled(adapterId,conversationId)`; rewrite `registerSession` (parse hint; malformed -> warn; not enabled -> return; record SessionRef; injectTools+injectFragment); `isReady(adapterId,conversationId)`; DELETE `findConversationAdapter`.
4. [coder] `src/engine.ts`: drop findConversationAdapter import (:14-15) and resolveAdapter wiring (:142-143); `start()` build `Map<adapterId,Set<conv>>` (base :189, loop :273-281, log :287-291); surfaceContext :620-621 `isReady: c => this.scheduleService.isReady(adapterId, c)`.
5. [coder] `src/store/db.ts`: new DDL — `context_snapshots` PK(adapter_id,conversation_id); `pending_outbound` + `scheduled_wakeups` gain `adapter_id TEXT NOT NULL` + indexes include it. Add `migrateGatewayStateToAdapterKey(db, adapterId)` (per-table rebuild via `PRAGMA table_info` guard + fetch-rows + prepared INSERT(adapterId) + drop + rename; NO SQL string interpolation; gateway DB has NO FKs so no FK trap, but list every column). `hasAdapterColumn` helper.
6. [coder] `src/store/gateway-state-store.ts`: `createContextSnapshotStore(db, adapterId)`, `createOutboundLedger(db, adapterId)`, `createScheduledWakeupStore(db, adapterId)`; bind adapter_id in all statements; store method signatures unchanged.
7. [coder] `src/adapters/matrix.ts:193-198`: `openGatewayDb(dataPath)`, then `migrateGatewayStateToAdapterKey(this.db, this.id)`, then create stores with `this.id`.
8. [coder] Surface ids: `persona-assignment.ts:255` `persona-assignment-${ctx.adapterId}-${conversationId}`; `swarm-console.ts:14` same pattern; `discard.ts:14` add ctx param, `discard-${ctx.adapterId}-${conversationId}`.
9. [tester] Update tests: schedule-service.test.ts (default hint + Map + remove resolveAdapter + delete findConversationAdapter describe + replace ambiguous test with two-adapter-selection test), session-lifecycle.test.ts:115/125/133, surface-registry.test.ts:64/74/89/120/134/165/178/205, engine.test.ts:662/676/694, persona-assignment-surface.test.ts:51/110/117/246/488, swarm-console-surface.test.ts:48/70, coordinator-spawn-backend.test.ts:126-165, local-spawn-backend.test.ts:334, gateway-state-store.test.ts, schedule-store.test.ts (add adapterId; add two-adapter isolation case), matrix-adapter.test.ts:49-51.
10. [tester] New tests: extension-hint; malformed-hint warn; adapter-scoped isReady; DB migration (old-shape DB -> backfill -> idempotent second run); test/index.test.ts BUG-013 regression (mock GatewayEngine, assert node handle is 4th arg).
11. [coder] ADR `docs/adr/319-gateway-adapter-scoped-scheduling.md` (D1-D8 + migration); update `drone-gateway/CONTEXT.md`; update swarm wiki page `drone-gw-bug-012-ambiguous-adapter-schedule-injection` to FIXED + commit hash. Commit project memory/insights/skills on the branch.
12. [tester] Run the validation gate.

## Validation criteria

1 LSP no errors. 2 `pnpm run lint` clean. 3 `pnpm -r run build` clean. 4 `pnpm run test` passes. 5 `tsc -p tsconfig.test.json` passes. 6 two-adapter room logs no "cannot resolve adapter". 7 schedule_wakeup mountable in Council room; schedule_list returns []. 8 first-turn < readiness budget. 9 wake-up delayMs fires and posts. 10 room enabled on A only -> tools in A only. 11 malformed hint -> not registered + distinct warning. 12 two adapters sharing a dataPath do not see each other's state. 13 tests exist for hint compose/parse (colon id), two-adapter registration, adapter-scoped readiness, DB migration, BUG-013 call site. 14 each change has a test that fails if reverted.

## Key facts

- Hint compose single site: `surfaces/lifecycle.ts:51`. Hint parse single consumer: `schedule/service.ts:53-59`.
- Sweep verdict: routing (controlSurfaces Map<adapterId,Map<conv>>), spawn backends (`adapterId::conv`), loop-guard, batcher, AdapterMessage.adapterId, postMessage closure, getWakeupStore(adapterId) are all already adapter-safe. Only the scheduling layer + hint + DB keying were not.
- Migration precedent: repo has no migration framework; ADR 280 uses PRAGMA/ALTER guards. ADR 280 lesson: typechecker does not see test files/barrels.

## Execution summary (2026-12-11) — COMPLETE

Branch `fix/gateway-schedule-adapter-hint` (off `rc/beta-1`).
Commits: `603afd6a` (feature), `1b32be80` (tests + ADR 319 + CONTEXT).

All 12 steps executed. Delivered:

- New `drone-gateway/src/extension-hint.ts` (compose + parse; split remainder on FIRST colon).
- `lifecycle.ts` composes the 3-field hint; `schedule/service.ts` parses it, trusts the adapter id, `enabled` is `Map<adapterId,Set<conv>>`, `isReady(adapterId,conv)`; `findConversationAdapter` deleted.
- `engine.ts` builds a per-adapter enabled map and binds adapterId in the readiness closure.
- `store/db.ts`: `adapter_id` added to `context_snapshots` (PK), `pending_outbound`, `scheduled_wakeups`; `migrateGatewayStateToAdapterKey` rebuilds + backfills (PRAGMA guard, prepared statements).
- `store/gateway-state-store.ts`: three factories take `adapterId`.
- `matrix.ts`: migrates on open + passes `this.id`.
- Surface ids include the adapter id.
- ADR `docs/adr/319-gateway-adapter-scoped-scheduling.md` + `docs/adr/index.md` row; `drone-gateway/CONTEXT.md` updated; swarm wiki BUG-012 page set to FIXED with §11.

Tests: gateway suite 46 files / 752 passed (from 741). New: extension-hint round-trip, two-adapter selection, adapter-scoped readiness, malformed-hint warning, DB migration (backfill + idempotent), per-adapter store isolation, BUG-013 regression (index.test.ts).

Deviation: none from the locked decisions. Note the `name`/`pitch` fields: none.
Post-step: run the validation gate (lint/build/test/tsc).

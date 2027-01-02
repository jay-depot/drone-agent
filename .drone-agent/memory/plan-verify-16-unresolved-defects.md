---
key: plan-verify-16-unresolved-defects
tags:
  - plan
  - verification
  - defects
  - triage
  - orchestration
  - read-only
created: 2026-12-31T22:56:13.893Z
updated: 2026-12-31T22:58:18.576Z
---

# Plan — Verify the 18 unresolved drone-agent defects

> NOTE ON THE KEY NAME: the key is `plan-verify-16-unresolved-defects` for historical
> reasons. The plan now covers **18** defects. D17 and D18 were added 2026-12-31 from the
> `lobster-assimilation-bug-reports-batch-2026-12-09` ledger, which is a defect register
> with fix status. The original 16 came from the vault `bugs.md` hub, the repo
> `.drone-agent/memory/` followups, and the swarm wiki. The key was not renamed, to avoid
> leaving a stale copy behind.

STATUS: ready for hand-off to an orchestrator. Read-only. No code changes.

## Purpose

Verify 18 defect claims from swarm memory against the live code. One verdict per defect, with file:line evidence, pinned to one commit. Fixes are planned LATER from the verdicts.

## Method (six moves, every step)

1. Read the claim (memory key or wiki page id).
2. Record the claim date.
3. Find the anchor by SYMBOL, not by line number (memory line numbers are stale — confirmed drift on D8: serverAllowlists moved 178→186 and 332→706).
4. Run the discriminating instrument. A green test suite is NOT an instrument.
5. Record the reading, quoted, with the exact line.
6. State the verdict.

Two rules: (a) the code is the truth, the memory is a hypothesis; (b) an anchor that cannot be found is itself a finding — record it, do not guess.

## Verdict record format

```
DEFECT:        D<n> / <local id>
CLAIM:         <one line>
SOURCE:        <memory key or wiki page id>
CLAIM DATE:    <date from the source>
ANCHOR:        <file:line, re-derived by symbol search>
INSTRUMENT:    <the exact command or read>
READING:       <what was observed, quoted>
VERDICT:       <one of six values>
EVIDENCE:      <file:line + exact text; for FIXED, the commit or ADR>
FIX INPUTS:    <the facts a later fix needs>
NOTES:         <drift, surprises, open questions>
```

Verdict vocabulary:

- CONFIRMED-OPEN — present as described.
- CHANGED-SHAPE — present, but the mechanism moved; give the new anchor.
- PARTIAL — some sub-claims hold; list each with its result.
- FIXED — gone; cite the commit or ADR.
- MISATTRIBUTED — symptom real, claimed mechanism wrong; give the true mechanism.
- CANNOT-VERIFY — a live host or runtime state is needed; name the missing instrument.

## Step 0 — Pre-flight (coder)

1. Confirm branch; do NOT run on main.
2. `git status` must be clean.
3. Record `git rev-parse HEAD`; put the hash at the top of every record.
4. `mkdir -p .drone-agent/verification`
5. Confirm the LSP is connected.
6. Confirm the just-landed TUI table fix is committed, so it is inside the pinned commit.

```sh
git branch --show-current
git status --porcelain
git rev-parse HEAD
mkdir -p .drone-agent/verification
```

## The 18 verification steps

### D1 — partial edit apply reported as hard failure

- Claim: a partially-applied edit returns success:false but the write landed and the diff/summary are dropped.
- Source: vault bugs.md BUG-001.
- Anchor: `drone-agent/src/shared/patch-applier/edit-body.ts`, symbol `partialFailureMessage` (lines 43, 57, 110).
- Instrument: read edit-body.ts; confirm the partial path returns `{status:'applied', value, diff, summary, partialFailureMessage}`. Read the 3 consumers — `plugins/memory/index.ts` (:263), `plugins/notepad.ts` (:142), `plugins/swarm/tools-wiki.ts` (:130) — and confirm each returns `{success:false, error: partialFailureMessage}` and omits diff+summary.
- Verdict rule: CONFIRMED-OPEN if partial still returns success:false AND still omits the diff.

### D2 — search__text glob false negative

- Claim: glob is passed to `rg --glob`, anchored to CWD not `path`; rg exits 1; tool reports a confident resultCount: 0. Also no `--` before the pattern.
- Source: vault bugs.md BUG-002.
- Anchor: `drone-agent/src/plugins/search/index.ts`, symbol `handleRegexSearch` (:354).
- Instrument: read the function; confirm glob reaches rg verbatim with the root as trailing path; confirm exit-1 maps to an empty result; confirm no `--` terminator. Run the repro in a /tmp scratch tree:
  `rg --no-heading --glob 'sub/dir/**/*.ts' PATTERN /tmp/anc/sub/dir` vs `rg --no-heading --glob '**/sub/dir/**/*.ts' PATTERN /tmp/anc/sub/dir`.
- Verdict rule: CONFIRMED-OPEN if the first returns nothing and the second matches.

### D3 — extension protocolVersion exact-equality, silent drop

- Claim: compared by exact equality in two places; the WS manifest gate drops the manifest and sends nothing back; the node stays connected as a plain beacon.
- Source: vault bugs.md BUG-003.
- Anchor: `drone-coordinator/src/beacon-ws.ts` :147; `drone-coordinator/src/routes/beacons.ts` :111; constant in `drone-core/src/extension-types.ts`; client `drone-swarm-common/src/extension-server.ts`.
- Instrument: read both gates (confirm `!==`); confirm the WS gate logs and returns with no error frame and no socket close; search for minProtocol/negotiate — confirm none.
- Verdict rule: CONFIRMED-OPEN if exact AND silent.

### D4 — ui tier enforced at invoke, not at inject

- Claim: `resolveToolSelections` never checks `exposed`, so a ui-tier capability is injected as an agent tool and only 403s on use.
- Source: vault bugs.md BUG-004.
- Anchor: `drone-coordinator/src/beacon-ws.ts` symbol `resolveToolSelections`; `drone-coordinator/src/routes/extensions.ts` :59 (invoke check); `drone-agent/src/plugins/extensions/tools.ts`.
- Instrument: read resolveToolSelections — confirm it enriches but never reads `exposed`; read the invoke route — confirm it does.
- Verdict rule: CONFIRMED-OPEN if the inject path has no tier check.

### D5 — injectionAck chain never fires in production

- Claim: registerSession gates on injectTools returning {applied:true}; it never gets it; every schedule_* returns HTTP 200 and writes nothing.
- Source: wiki `extension-injection-ack-never-fires-in-production`.
- Anchor: `drone-gateway/src/schedule/service.ts` :92 (`tools injection unconfirmed`); the ack waiter + timeouts; `drone-gateway/src/store/db.ts` :198 (`scheduled_wakeups`).
- Instrument: code read — confirm the gate on applied:true, the waiter armed before the write, the three timeouts (beacon 5000ms, coordinator 15s, SDK 8000ms), and no retry. LIVE (gateway host): `sqlite3 ~/.drone-gateway/adapters/*/data/gateway.sqlite 'SELECT count(*) FROM scheduled_wakeups;'` and `grep -c 'tools injection unconfirmed' ~/.drone-gateway/gateway.log`. Memory: 0 rows / 54 unconfirmed as of 2026-12-31.
- Verdict rule: CONFIRMED-OPEN if the gate still fails once and the live table is empty; else CANNOT-VERIFY with the two commands named.

### D6 — beacon --pre-approval-token-path never burns the token

- Claim: redeem is outside try/catch, main() runs bare, no unhandledRejection handler; any throw kills the beacon before app.listen.
- Source: memory `diagnosis-beacon-pat-never-burned`; wiki `beacon-pre-approval-token-redemption-defects` (re-checked 2026-12-29).
- Anchor: `drone-beacon/src/index.ts`, symbols `redeemPreApprovalToken`, `parseArgs`, `main`.
- Instrument: confirm the redeem call is outside try/catch; `grep -rn 'unhandledRejection|uncaughtException' drone-beacon/src` (ALREADY RUN: 0 hits — confirm); confirm parseArgs has no else branch; confirm the beacon does not exit after redemption (compare drone-gateway/src/index.ts and mcp-swarm/src/index.ts, which do); check the 4 sub-claims (unguarded, not one-shot, registers as extension, pins the token cert).
- Verdict rule: PARTIAL if some sub-claims hold; CONFIRMED-OPEN if all four.

### D7 — gateway idle timer kills live turns

- Claim: the idle timer arms at turn end and never clears at turn start; a long turn is killed; the dying child deletes the new session; restored context is one turn stale.
- Source: wiki `drone-gateway-mid-turn-idle-kill` (diagnosed, not implemented, 2026-12-14).
- Anchor: `drone-gateway/src/surfaces/lifecycle.ts`.
- Instrument: WARNING — the page's own re-confirmation grep is `armIdleTimer`/`clearIdleTimer`, and THAT GREP RETURNS 0 HITS in drone-gateway/src (ALREADY RUN). The page's instrument is dead. Instead search `idleTimeout`, `expireIdle`, `setTimeout`, and the lifecycle class. Find the arming site and the clearing site. Confirm whether arming is on the turn-end path only. Confirm whether any sessions.delete is identity-guarded.
- Verdict rule: CONFIRMED-OPEN if armed at turn end and never cleared at turn start; CHANGED-SHAPE if refactored; FIXED if a clear-at-turn-start exists. Record the dead grep either way.

### D8 — MCP per-server allowedTools unenforced

- Claim: mcp.servers.<id>.allowedTools is computed into serverAllowlists and never read.
- Source: memory `followup-mcp-server-allowlist-unenforced`.
- Anchor: `drone-agent/src/plugins/mcp/index.ts`, symbol `serverAllowlists` (:186, :706).
- Instrument: `grep -rn serverAllowlists` over the workspace — ALREADY RUN: 2 hits, both writes; confirm no reader. Confirm filteredToolCount is still computed and reported. Read the contrast: confirm the per-persona allowedTools IS enforced at the runtime__list_tools seam.
- Verdict rule: CONFIRMED-OPEN if write sites and no read site.

### D9 — abnormal agent exit unreported and unreaped

- Claim: deregistration runs only from the graceful onShutdown hook; the affected launch mode installs no signal handler; agent_sessions rows are write-once with no reaper; dead agents look connected forever.
- Source: wiki `abnormal-agent-exit-is-unreported-and-unreaped` (bug report 2026-11-26).
- Anchor: drone-beacon agent-session table + socket map; `drone-agent/src/interactive.ts` (signal handlers); drone-coordinator processing reaper.
- Instrument: read interactive.ts and count the `process.once` sites (memory: three, all there, none on the --once JSON path). Read the beacon for a reaper that deletes rows the socket map does not hold. Read the coordinator for a 1h processing reaper. LIVE (beacon host): compare agent_sessions row count with live socket count.
- Verdict rule: PARTIAL by construction (steps 1–11 landed 2026-11-26). Report each of the three parts as present or absent.

### D10 — beacon presents a self-signed CN=localhost cert

- Claim: a beacon presents a self-signed CN=localhost cert, so every coordinator call 401s.
- Source: wiki `beacon-presents-self-signed-localhost-cert` (2026-12-21).
- Anchor: drone-beacon cert generation + identity persistence. Related ADRs 314, 316, 317, 332.
- Instrument: read the beacon cert path; determine the presented cert and its CN; check whether a CA-issued cert is preferred and self-signed is only a fallback. LIVE (beacon host): `openssl x509 -in <beacon-cert.pem> -noout -subject -issuer`.
- Verdict rule: CONFIRMED-OPEN if still self-signed CN=localhost; FIXED if CA-issued.

### D11 — CLI flag loses to the config file

- Claim: beacon keys resolve as `userSwarmConfig.beaconHost ?? config.beaconHost`, so the config file beats `--beacon-host`; contradicts cli.ts and ADR 302.
- Source: wiki `cli-flag-loses-to-config-file-in-drone-agent` (2026-12-09).
- Anchor: `drone-agent/src/index.tsx` :141, :148; `drone-agent/src/cli.ts` :13, :174, :239. **ADR 315 is `cli-over-config-beacon-precedence` — CONFIRMED TO EXIST. READ IT.**
- Instrument: find the beacon-host resolution expression; determine which side wins; read ADR 315 and compare with the code; read cli.ts :13 and :174.
- Verdict rule: CONFIRMED-OPEN if config still wins; FIXED if the flag wins and ADR 315 is implemented. The ADR-315-title-vs-wiki conflict is the key reading.

### D12 — coordinator WS push carries no event id

- Claim: publishEvent/publishMutationEvent send no event id; the UI synthesizes local ids; a REST fetch can clobber a live WS event.
- Source: memory `followup-coordinator-ws-event-ids`.
- Anchor: `drone-coordinator/src/ws-pubsub.ts`; UI type `WsEventMessage`; consumers session-detail.tsx, topology.tsx, beacon-detail.tsx.
- Instrument: read ws-pubsub.ts — confirm the payload shape has no id; read session-detail.tsx — confirm the keying and the REST/WS merge.
- Verdict rule: CONFIRMED-OPEN if no id and the merge is still overwrite-by-source.

### D13 — memory recall cache key mismatch

- Claim: recall() reads cache.get(rawKey) but writes use the sanitized key, so the cache misses for separator-bearing keys.
- Source: memory `followup-memory-edit-action`, "Open item" section.
- Anchor: `drone-agent/src/plugins/memory/index.ts`, symbols `recall`, `store`, and the sanitize helper.
- Instrument: compare the key passed to cache.get with the key passed to cache.set; confirm the disk fallback still works.
- Verdict rule: CONFIRMED-OPEN if the keys differ. Note it is a performance defect only (the disk fallback hides it).

### D14 — inbound media silently dropped

- Claim: an m.image event is reduced to content.body and the bytes are dropped; the pipeline is text: string only.
- Source: wiki `drone-gateway-inbound-media-is-silently-dropped` (2026-12-14).
- Anchor: `drone-gateway/src/adapters/matrix.ts` (content.body reduction); `AdapterMessage`; the coordinator payload. **ADR 326 is `gateway-inbound-image-attachments` — READ IT.**
- Instrument: read the matrix adapter's m.image handling; search the package for mxcUrlToHttp (memory: 0 hits); read ADR 326 to see whether the design was executed.
- Verdict rule: CONFIRMED-OPEN if the drop is present; PARTIAL if ADR 326 landed part of the path; FIXED if images now reach a turn.

### D15 — drone-swarm CLI --beacon dialect stale

- Claim: every session subcommand except `transcript` 404s against a beacon; `--coordinator` works.
- Source: wiki `drone-swarm-cli-beacon-dialect-stale-vs-coordinator` (2026-10-26).
- Anchor: the drone-swarm session subcommands; the beacon proxy routes.
- Instrument: enumerate the routes the --beacon path calls; enumerate the routes the beacon proxies; diff the two sets.
- Verdict rule: CONFIRMED-OPEN if the called routes are not proxied. Note the entrypoint trap: the entrypoint is `bin/drone-swarm`, not `dist/index.js`.

### D16 — file__apply_diff needs the patch under `patch`

- Claim: the diff must go under `patch`, not `diff`; two headerless hunks parse as one; 23 measured recurrences.
- Source: wiki `drone-agent-file-apply-diff-parameter-name-and-hunk-headers`.
- Anchor: the file__apply_diff tool definition in `drone-agent/src/plugins/file.ts`.
- Instrument: read the inputSchema — confirm the parameter name and the required list; read the description — determine whether it names the parameter plainly; confirm the parser's behaviour on two headerless hunks.
- Verdict rule: CONFIRMED-OPEN if the schema requires `patch` and the description does not state it plainly. Record the recurrence count.

### D17 — console list commands have no server-side default --limit (ADDED 2026-12-31)

- Claim: the console list commands have no server-side default `--limit`; `truncationTail` never fires for the unpaged case.
- Source: wiki `lobster-assimilation-bug-reports-batch-2026-12-09` (BUG-006, GAPS id G1 residual); report file `BUG-006-console-list-no-default-limit.md`. Ledger status as of 2026-12-09: OPEN.
- Anchor: `drone-gateway/src/console/commands.ts` (symbol `paginate`, :45; `DEFAULT_LIST_LIMIT` imported at :3 and used at :46); `drone-gateway/src/console/format.ts` (symbol `truncationTail`, :17; `overrunTail`, :7); the coordinator list routes.
- Instrument:
  - Read `paginate` — confirm the default limit is applied CLIENT-side (in the gateway console), not server-side.
  - Search `drone-coordinator/src` for a server-side default page limit. Spot check ALREADY RUN: `DEFAULT_LIST_LIMIT|DEFAULT_PAGE_LIMIT|limit ??` returned 0 hits in `drone-coordinator/src`.
  - Confirm the coordinator list route applies no default limit, so an unpaged request returns all rows and `truncationTail` never fires.
  - **READ ADR 308 FIRST.** ADR 308 is `gateway-console-list-paging-and-reply-budget`. It is named for console-list paging and may have closed part or all of this defect. If ADR 308 covers it, the verdict is FIXED or PARTIAL, not OPEN.
- Verdict rule: CONFIRMED-OPEN if the default is client-side only and the coordinator returns all rows for an unpaged request. CHANGED-SHAPE if a server default now exists under another name. FIXED if ADR 308 addresses it.
- Note: this defect did NOT appear in the original 16. It was found by reading the lobster-assimilation ledger, which is a defect register with fix status. The plan's own risk #4 predicted this class of omission.

### D18 — persona frontmatter parsed twice, both silently (BUG-008) (ADDED 2026-12-31)

- Claim: two duplicate regexes parsed persona frontmatter; an unclosed fence silently produced an `undefined` tool allowlist (a security-adjacent silent failure — `allowedTools: undefined` means an unenforced allowlist).
- Sub-claim (fold-in): the hyphenated-key defect — a `\w+` key regex cannot match `self-improvement:`, so the key and its tool lines were silently dropped, and `reflect` lost two `defaultHidden` tools (`principle`, `mark_examined`).
- Source: wiki `drone-agent-persona-frontmatter-single-parser-bug-008` (BUG-008); wiki `drone-agent-persona-loader-hyphenated-key-defect` (the fold-in; its suggested `[\w-]+` fix is OBSOLETE — do not apply it); ledger page `lobster-assimilation-bug-reports-batch-2026-12-09`. Ledger status: mostly shipped, with a live residual.
- Anchor: `drone-agent/src/plugins/persona/loader.ts` (:49 names `parsePersonaFrontmatter`; :107 and :140 the error-diagnostic path); `drone-common/src/persona-frontmatter.ts` (the shared parser); `drone-swarm-common/src/persona-metadata.ts` (`FRONTMATTER_RE` — confirm DELETED); `drone-coordinator/src/default-assets.ts` (:244–:251, the `coordinator-admin` seed).
- Instrument:
  - Confirm the shared parser `parsePersonaFrontmatter` exists in `drone-common` and that `loader.ts` is now an adapter over it. Spot check: `loader.ts:49` names it — CONFIRMED by read.
  - Confirm `FRONTMATTER_RE` is gone from `drone-swarm-common`.
  - Read the `coordinator-admin` seed in `default-assets.ts` around :244–:251. Check (a) the fence closes, and (b) the tool names are prefixed (`swarm__wiki_read`, not `wiki_read`). Spot check: the seed site exists at :244–:251; the seed CONTENT was not read. Read it.
  - Confirm ADR 311 exists. (Spot check: ADR 311 is `persona-frontmatter-validation` — CONFIRMED present in `docs/adr/`.)
  - Confirm the hyphenated-key symptom is closed: test that a `premountedTools` block with a `self-improvement:` key survives the parse.
- Verdict rule: PARTIAL by construction. Report each sub-claim separately: (1) shared parser landed; (2) drone-swarm-common regex deleted; (3) coordinator-admin seed fence closed; (4) coordinator-admin phantom tool names fixed; (5) ADR 311 + its index row present; (6) the hyphenated-key symptom is closed by the shared parser.
- Note: this defect did NOT appear in the original 16. It was found by reading the lobster-assimilation ledger. The hyphenated-key page is a SECOND SYMPTOM of the same cause, so it is a sub-claim here, not its own D-item.

## Dispatch groups and order

Default order: D1..D18 in list order ("each of these in turn").

Parallel groups (different packages; no read conflict; each subagent writes only its own record files):

- A: D1, D2, D8, D11, D13, D16 — drone-agent
- B: D3, D4, D12, D18 — drone-coordinator (+ drone-common)
- C: D5, D7, D14, D17 — drone-gateway
- D: D6, D10, D15 — drone-beacon + drone-swarm
- E: D9 — cross-cutting, needs the beacon host

Host-dependent: D5, D9, D10. Run last. If the host is unreachable, mark CANNOT-VERIFY and record the exact command.

Severity order (alternative): D5, D6, D7, D18, D1, D2, D8, D11, D9, then the rest. (D18 is placed high because an unenforced tool allowlist is security-adjacent.)

## Output artifacts

- One record per defect: `.drone-agent/verification/D01-partial-edit.md` … `D18-persona-frontmatter.md`.
- One summary: `.drone-agent/verification/SUMMARY.md` — 18 rows: id, claim date, verdict, anchor, one-line evidence.
- Commit all. For this project, `.drone-agent` contents are checked in on a feature branch.

## Validation criteria

1. Eighteen records exist, each in the section-4 format.
2. Every record names the pinned commit from Step 0.
3. Every verdict cites file:line evidence (CANNOT-VERIFY cites the missing instrument instead).
4. No verdict rests on a memory claim alone.
5. Anchors are re-derived by symbol search; no line number is copied from memory; an unfindable symbol is recorded.
6. Every FIXED verdict cites a commit or an ADR.
7. The tree is unchanged: `git status` shows only the new `.drone-agent/verification/` files.
8. LSP clean: zero errors, zero warnings, over the workspace (proves the tree was not disturbed).
9. `pnpm run typecheck` exits 0.
10. `pnpm -r run build` exits 0.
11. `pnpm run lint` exits 0. HAZARD: lint runs Prettier repo-wide and can rewrite files. Run it, then check `git status` again; revert any rewritten file and record the event.
12. `pnpm run test` exits 0.
13. SUMMARY.md reconciles with the 18 records (count rows; count files; they must match).

## Risks and traps

1. Stale memory instruments. The D7 page says re-confirm with `grep armIdleTimer`; that grep returns 0 hits on the current tree. A stored instrument decays like a stored fact. Re-derive every instrument.
2. Line-number drift. Confirmed on D8: 178/332 → 186/706. Never trust a memory line number.
3. Green-build blindness. D5 shipped green and never ran. A passing suite is not evidence a feature works. Read the table the feature writes.
4. Two-sided error. A defect marked open can be fixed (D11 has an ADR named for the fix; D17 may be covered by ADR 308). A defect marked fixed can be open. Check both directions. **This trap fired during planning: the 16-defect list was incomplete. Reading the lobster-assimilation ledger found D17 and D18. The register is not exhaustive either — treat the list as a floor, not a ceiling.**
5. Partial defects. D6, D9, and D18 are lists of sub-claims; a single verdict is wrong for them.
6. The formatter. See criterion 11.
7. `.drone-agent` is checked in. The record files are part of the commit. Do not write scratch files into `.drone-agent/memory/` — that path is project memory.
8. Number collision. Defect ids collide across series (`BUG-00x` from 2026-12-09, `DRONE-GW-BUG-00x` from 2026-10-05, the vault `BUG-00N` hub, per-defect wiki numbering). Always disambiguate by package + source page, never by number alone. The D-numbers in this plan are local to this plan.

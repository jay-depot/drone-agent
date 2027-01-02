# Verification Summary — 18 unresolved drone-agent defects

**Pinned commit:** `973128c0e8a4b7b24897cbeb69305f0f19421619`
**Branch:** `fix/tui-markdown-tables`
**Mode:** read-only. No source file was changed.
**Records:** 18, one per defect (`D01-*.md` … `D18-*.md`).

## Tally

| Verdict        | Count | Defects                                |
| -------------- | ----- | -------------------------------------- |
| CONFIRMED-OPEN | 9     | D1, D2, D3, D4, D5, D8, D12, D15, D16  |
| FIXED          | 4     | D7, D11, D13, D17                      |
| PARTIAL        | 4     | D6, D9, D14, D18                       |
| CHANGED-SHAPE  | 1     | D10                                    |
| CANNOT-VERIFY  | 0     | — (two sub-claims deferred, see below) |

Memory was wrong in **both** directions, as the plan predicted:

- **Fixed but still filed as open (4):** D7, D11, D13, D17 — each has a landed ADR (323, 315, 304, 308). Their wiki pages still read "open" / "not implemented".
- **Open but with a wrong mechanism (2):** D6 sub-claims (b) and (c); D10 in whole.

## The table

| #   | Defect                                                  | Verdict        | Anchor                                                              | One-line evidence                                                                                                                                                                                                                                                                                                         |
| --- | ------------------------------------------------------- | -------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Partial edit apply reported as hard failure             | CONFIRMED-OPEN | `patch-applier/edit-body.ts:110`; 3 consumers                       | Partial path returns `{success:false, error}`; all 3 consumers write first, then drop `diff`+`summary` (`memory/index.ts:305`, `notepad.ts:145`, `tools-wiki.ts:178`).                                                                                                                                                    |
| D2  | `search__text` glob false negative                      | CONFIRMED-OPEN | `plugins/search/index.ts:387`                                       | `--glob` reaches rg verbatim; root is trailing positional; `:404` exit-1 → `:409 resultCount:0`; no `--`. Repro asymmetry reproduced.                                                                                                                                                                                     |
| D3  | Extension `protocolVersion` exact-equality, silent drop | CONFIRMED-OPEN | `beacon-ws.ts:147`; `routes/beacons.ts:111`                         | Two strict `!==` gates; WS gate is `logger.warn` + bare `return`, no error frame, no close. HTTP gate DOES return 400+body (only WS is silent).                                                                                                                                                                           |
| D4  | `ui` tier enforced at invoke, not inject                | CONFIRMED-OPEN | `beacon-ws.ts:259`; `routes/extensions.ts:59`                       | `resolveToolSelections` never reads `exposed`; the only `exposed` check is invoke-time 403.                                                                                                                                                                                                                               |
| D5  | injectionAck chain never fires                          | CONFIRMED-OPEN | `schedule/service.ts:90-97`                                         | Registration gated on `applied`; waiter armed before write but cold-agent race + 5s/8s/15s timeouts leave it unconfirmed on the only try; no retry. Live half not run (no `~/.drone-gateway`).                                                                                                                            |
| D6  | Beacon PAT never burns the token                        | PARTIAL        | `drone-beacon/src/index.ts:451`                                     | (a) unguarded redeem CONFIRMED (bare `main()`, 0 signal handlers); (b) not-one-shot true, but "redeemable twice" REFUTED (coordinator burns once, 409); (c) MISATTRIBUTED — extension hint is inert (no classifier keys on it); (d) stale cert pin CONFIRMED.                                                             |
| D7  | Gateway idle timer kills live turns                     | FIXED          | ADR 323                                                             | `lifecycle.ts:217` resets the timer at TURN START; deletes are identity-guarded (`sessions.get(key) === managed`). The page's own `armIdleTimer` grep is dead (symbols renamed).                                                                                                                                          |
| D8  | MCP per-server `allowedTools` unenforced                | CONFIRMED-OPEN | `mcp/index.ts:186,706`                                              | Both `serverAllowlists` hits are writes; no reader. `filteredToolCount` still computed `:713`. Contrast: persona allowlist enforced at `plugin-engine.ts:1122`.                                                                                                                                                           |
| D9  | Abnormal agent exit unreported/unreaped                 | PARTIAL        | `agent-reaper.ts:15`; `swarm-sessions.ts:210`                       | (a) agent-side self-announce still onShutdown-only — PRESENT; (b) `--once` JSON signal handler ABSENT (fixed: `interactive.ts:257`); (c) reapers ABSENT (fixed: beacon `agent-reaper.ts` + coordinator `markStrandedProcessingSessions`). LIVE: 4 rows (not 937).                                                         |
| D10 | Beacon presents self-signed `CN=localhost` cert         | CHANGED-SHAPE  | `tls.ts:79`; `index.ts:479-487`                                     | `beacon-cert.pem` IS self-signed CN=localhost, BUT it is not what the beacon presents to the coordinator — the client cert is the RAM-only session key; live `node-client-cert.pem` is CA-issued (`CN=ambicatus`, `CN=drone-swarm-ca`).                                                                                   |
| D11 | CLI flag loses to config file                           | FIXED          | ADR 315                                                             | `swarm/index.ts:137` now `config.beaconHost ?? userSwarmConfig.beaconHost ?? DEFAULT` (flag first). ADR 315 Status: Implemented.                                                                                                                                                                                          |
| D12 | Coordinator WS push carries no event id                 | CONFIRMED-OPEN | `ws-pubsub.ts:42-47`                                                | Payload `{type,sessionId,eventType,payload}` has no `id`; UI synthesizes `ws-…`; REST merge is `setEvents(data)` (overwrite-by-source).                                                                                                                                                                                   |
| D13 | `memory` recall cache key mismatch                      | FIXED          | ADR 304                                                             | The cache was removed wholesale (ADR 304 D1). `memory/index.ts:75` is a direct disk read; zero `cache` refs. The mismatch cannot occur.                                                                                                                                                                                   |
| D14 | Inbound media silently dropped                          | PARTIAL        | `matrix.ts:434,472`; `types.ts:86`                                  | ADR 326 executed (fetchImageBytes + `mxcUrlToHttp`); BUT coordinator mode drops images (`coordinator-spawn-backend.ts:124-131`) and the path is gated `media.enabled` default false.                                                                                                                                      |
| D15 | `drone-swarm --beacon` dialect stale                    | CONFIRMED-OPEN | `client.ts:82,104,119,149-190` vs `beacon/routes/sessions.ts:14,36` | `--beacon` calls `/sync/sessions*` + lifecycle verbs; the beacon serves only `GET /sessions` and `/sessions/:id/transcript`. Only `session transcript` works.                                                                                                                                                             |
| D16 | `file__apply_diff` needs the patch under `patch`        | CONFIRMED-OPEN | `file.ts:340`                                                       | `required: ['path','patch']`; description names the payload "a patch string" but not the parameter. Two headerless hunks collapse (`unified-diff-parser.ts:100-107`). 23 recurrences.                                                                                                                                     |
| D17 | Console list commands have no server default `--limit`  | FIXED          | ADR 308                                                             | `limits.ts:1 DEFAULT_LIST_LIMIT = 50`; `commands.ts:46 ?? DEFAULT_LIST_LIMIT`; `format.ts:23` overrun branch. Server-side default absent by design (passes limit through).                                                                                                                                                |
| D18 | Persona frontmatter parsed twice, both silently         | PARTIAL        | `persona/loader.ts:10,64,138`; `persona-frontmatter.ts:59,130`      | All six sub-claims PRESENT: shared parser + adapter; `FRONTMATTER_RE` gone from drone-swarm-common; `coordinator-admin` fence closes; seed tools prefixed; ADR 311 + index row; hyphenated-key symptom closed (live `reflect` parse retains `self-improvement`). The BUG-008 class is FIXED; the registry entry is stale. |

## Drift and traps recorded during the run

1. **Dead instruments (2).** D7's page says re-confirm with `grep armIdleTimer|clearIdleTimer` — 0 hits, symbols renamed. D10's symptom came from a _different host_ (openhabian); not reproducible on this host.
2. **Stale line numbers (all).** Every anchor was re-derived by symbol search. Confirmed drift: D8 `serverAllowlists` 178/332 → 186/706; D9 `heartbeat.ts:42→49`, `index.tsx:592→617`; D6 `main()` :724→:693.
3. **Fix-vs-file mismatch (4).** D7, D11, D13, D17 each have a landed ADR and still-filed wiki pages. The ADR _named for the fix_ (D11's ADR 315) was the key reading.
4. **Green-build blindness (D5).** Shipped green, never ran. The live table is the only real instrument; it could not run here.
5. **Wrong mechanism (D6b/c, D10).** D6's "redeemable twice" is the opposite of the coordinator's one-shot burn. D6's "registers as extension" is inert. D10's self-signed cert is real but is not the coordinator-facing cert.
6. **`.drone-agent` Prettier reflow.** `pnpm run lint` reflowed two `.drone-agent` files (the plan memory, the insights JSON). Both were reverted with `git restore`; recorded per validation criterion 11. No source file was touched.
7. **Live evidence (D9).** `agent_sessions` fell 937 → 4 rows, direct proof the reaper shipped _and runs_.

## Deferred sub-claims (CANNOT-VERIFY parts)

These two live-runtime checks could not run read-only; the exact commands are recorded in their records for a later run:

- **D5** (no `~/.drone-gateway` on this host):
  `sqlite3 ~/.drone-gateway/adapters/*/data/gateway.sqlite 'SELECT count(*) FROM scheduled_wakeups;'`
  `grep -c 'tools injection unconfirmed' ~/.drone-gateway/gateway.log`
- **D9(d)** (socket map is in-process):
  `curl -s http://127.0.0.1:3457/agents`

## Gates (Step 8)

| Gate                                     | Result                                                                |
| ---------------------------------------- | --------------------------------------------------------------------- |
| LSP diagnostics                          | Clean — zero errors, zero warnings                                    |
| `pnpm run typecheck`                     | exit 0                                                                |
| `pnpm -r run build`                      | exit 0                                                                |
| `pnpm run test`                          | exit 0 — 441 files passed / 5 skipped; 5608 tests passed / 19 skipped |
| `pnpm run lint`                          | exit 0 — all files "unchanged"; two `.drone-agent` reflows reverted   |
| Tree unchanged (outside `verification/`) | confirmed clean                                                       |

## What the fixes must address (index for the next phase)

**Genuinely open (9):** D1, D2, D3, D4, D5, D8, D12, D15, D16.

**Partly open (4):** D6 (a) + (d); D9 (a) agent-side only; D14 (coordinator mode + `media.enabled` default); D18 (registry entry stale — no code fix, a bookkeeping fix).

**No code fix needed (5):** D7, D11, D13, D17 (fixed), D10 (the coordinator-facing path is already CA-issued; only the file-name/symptom needs re-describing).

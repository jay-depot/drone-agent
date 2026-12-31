DEFECT: D17 / D17-console-default-limit
PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619 (branch fix/tui-markdown-tables)
CLAIM: the console list commands have no server-side default `--limit`; `truncationTail` never fires for the unpaged case.
SOURCE: wiki `lobster-assimilation-bug-reports-batch-2026-12-09` (BUG-006, GAPS id G1 residual); report file `BUG-006-console-list-no-default-limit.md`. Ledger status as of 2026-12-09: OPEN.
CLAIM DATE: 2026-12-09 (ledger status OPEN at that date)
ANCHOR: drone-gateway/src/console/commands.ts:42-54 (`paginate`, default at :46); drone-gateway/src/console/limits.ts:1
(`export const DEFAULT_LIST_LIMIT = 50;`); drone-gateway/src/console/format.ts:7-37 (`overrunTail` :7, `truncationTail` :17);
coordinator route drone-coordinator/src/routes/swarm.ts:355-372 (GET /sessions).
INSTRUMENT: Read of drone-gateway/src/console/{commands,limits,format}.ts; `rg -n "DEFAULT_LIST_LIMIT" drone-gateway/src`;
read of drone-coordinator/src/routes/swarm.ts:355-372; `rg -n "DEFAULT_LIST_LIMIT|DEFAULT_PAGE_LIMIT|limit \?\?" drone-coordinator/src`;
read of drone-coordinator/src/db/swarm-sessions.ts:130-172; read of docs/adr/308-gateway-console-list-paging-and-reply-budget.md (Status: Implemented).
READING: ADR 308 IS EXECUTED and closes the defect.
CLIENT-SIDE DEFAULT EXISTS: commands.ts:46 `const limit = Math.max(0, intFlag(flags, 'limit') ?? DEFAULT_LIST_LIMIT);`
with limits.ts:1 `export const DEFAULT_LIST_LIMIT = 50;`. So an unpaged list command now pages at 50 (it is
client-side, in the gateway console — which is what ADR 308 D1/D3 decided; sessions page server-side via D2,
the other three slice on the client).
`truncationTail` NOW FIRES for the unpaged case: format.ts:17-26 — `if (shown === 0 && total > 0) return overrunTail(...);`
`if (shown >= total) return '';` `return `… ${total - shown} more (showing ${offset + 1} to ${offset + shown} of ${total}; use --limit/--offset)`;`
The dead condition the report named ("`shown === total` → never shows") is handled by the overrun branch (:23)
and by the fact that the console now slices to 50 so `shown < total` is true for any list over 50.
Coordinator server-side default: CONFIRMED ABSENT — the report's spot check holds. swarm.ts:363-370 passes
`limit: limit !== undefined ? Number(limit) : undefined` straight through (no default), and
db/swarm-sessions.ts:158-160 only appends `LIMIT ?` when `options.limit !== undefined`. So GET /sessions with no
`limit` returns ALL rows (subject to the archived-exclude default, ADR D5). This is by design: ADR 308 D2 pages
sessions server-side only when the console sends a limit; the console now always sends one (default 50).
VERDICT: FIXED
EVIDENCE: docs/adr/308-gateway-console-list-paging-and-reply-budget.md:25 — "**Status**: Implemented";
:50-52 — "**D1 — Default page size.** The default is 50. One constant, `DEFAULT_LIST_LIMIT = 50`, in a new file `drone-gateway/src/console/limits.ts`. All four list commands use it."
:40-42 — "The truncation hint was also dead. `truncationTail` showed a hint only when `shown < total`. An unpaged list has `shown === total`. So the hint never showed for the case that needed it."
drone-gateway/src/console/limits.ts:1 — `export const DEFAULT_LIST_LIMIT = 50;`
drone-gateway/src/console/commands.ts:46 — `const limit = Math.max(0, intFlag(flags, 'limit') ?? DEFAULT_LIST_LIMIT);`
drone-gateway/src/console/format.ts:23 — `if (shown === 0 && total > 0) return overrunTail(offset, total, limit);`
FIX INPUTS: (none — closed by ADR 308.) For reference the fix is client-side by design (D1/D3): the console applies the 50-row
default and slices locally; the coordinator route deliberately keeps no server-side default (swarm.ts:363-370).
NOTES: The report's sub-claims split cleanly:
(a) "console list commands have no server-side default --limit" — TRUE and STILL TRUE (swarm.ts:363-370,
db/swarm-sessions.ts:158-160). But it is no longer a defect: the default moved to the console client
(commands.ts:46) exactly as ADR 308 D1/D3 specified, so the console never sends an unpaged request.
(b) "`truncationTail` never fires for the unpaged case" — FIXED (format.ts:23 overrun branch + the client 50-cap
making `shown < total` reachable).
This is a FIXED by ADR 308 (named for console-list paging), not CHANGED-SHAPE: the named ADR is the closure.
`DEFAULT_LIST_LIMIT` exists in drone-gateway only (not drone-coordinator) — confirmed by the two greps.

---
key: plan-bug-006-console-list-paging
tags:
  - plan
  - bug-006
  - drone-gateway
  - drone-coordinator
  - swarm-console
  - paging
  - reply-budget
created: 2026-12-09T22:41:42.236Z
updated: 2026-12-09T22:41:42.236Z
---

# Plan — BUG-006: Gateway console list commands: default page size and reply budget

## What we build, and why

The `drone-gateway` has a chat control surface. The name is `swarm-console`. A user types commands in a chat room.

Four commands list data: `swarm.session.list`, `swarm.persona.list`, `swarm.skill.list`, and `swarm.beacon.list`.

Today these commands have no default page size. `swarm.session.list` sends `limit: undefined` to the coordinator. The coordinator returns all sessions. On this host that was 2,384 sessions, about 414 KB. ADR 268 stops the reply from killing the gateway. But the reply is still about 100 KB. The gateway sends about 5 large chat messages. The list is cut in the middle. The reader cannot see what was cut.

The truncation hint is also dead. `truncationTail` shows a hint only when `shown < total`. An unpaged list has `shown === total`. So the hint never shows for the case that needs it.

This plan adds a default page size. It adds a hard reply budget. It makes the truncation hint correct.

## Locked decisions

- **D1 — Default page size.** The default is 50. One constant, `DEFAULT_LIST_LIMIT = 50`, in a new file `drone-gateway/src/console/limits.ts`. All four list commands use it.
- **D2 — Server paging for sessions.** `swarm.session.list` pages on the server. The endpoint `GET /api/sessions` already supports `limit` and `offset`.
- **D3 — Client paging for the other three.** `GET /api/personas`, `GET /api/skills`, and `GET /api/beacons` return a bare array. They do not change. The command slices the array on the client.
- **D4 — Flags.** All four list commands accept `--limit` and `--offset`. Add both names to the `valueFlags` array of each command. The parser treats an undeclared flag as boolean `true`.
- **D5 — Archived default.** The endpoint `GET /api/sessions` hides archived sessions by default. A new query parameter `includeArchived` includes them. An explicit `status` parameter cancels the default hide. An explicit `exclude` parameter is used as given. (The `drone-swarm` CLI and the coordinator UI already hide archived on the client. They do not change. The `mcp-swarm` tool and the agent `/swarm-session list` command inherit the new default. This is accepted.)
- **D6 — Console opt-out.** `swarm.session.list` accepts `--include-archived`. It sends `includeArchived=1`.
- **D7 — A limit of 0 means "no rows".** The database function `listSwarmSessions` must honor `limit: 0`. Today it treats 0 as "no limit".
- **D8 — Budget value.** The reply budget is 20,000 characters. It reuses the constant `DEFAULT_MAX_CHUNK_CHARS` from `drone-gateway/src/split-message.ts`. Do not make a new constant.
- **D9 — Budget seam.** Enforce the budget in one place: the surface `drone-gateway/src/surfaces/swarm-console.ts`, after `command.run`. The budget applies to JSON output too. The reply is refused, not cut.
- **D10 — Truncation tail.** Form: `… {total-shown} more (showing {offset+1} to {offset+shown} of {total}; use --limit/--offset)`. Show the tail when `shown < total` and `shown > 0`.
- **D11 — Empty page with rows.** Form: `… {total} more (Overrun. {reason}. use --limit/--offset)`. The reason is one of: `limit 0`, `{offset} > {total}`, `{offset} >= {total}`.
- **D12 — Record.** The change is a patch for `drone-gateway` and `drone-coordinator`. Record it in ADR 308 and in one changeset.

## Steps

### Step 1 — coder — Create the constants file

Create `drone-gateway/src/console/limits.ts`:

```ts
export const DEFAULT_LIST_LIMIT = 50;
```

### Step 2 — coder — Rewrite the formatters

Replace the body of `drone-gateway/src/console/format.ts`. Depends on: none.

````ts
import { DEFAULT_MAX_CHUNK_CHARS } from '../split-message.js';

export function formatJson(value: unknown): string {
  return '```json\n' + JSON.stringify(value, null, 2) + '\n```';
}

function overrunTail(offset: number, total: number, limit: number): string {
  if (limit === 0) {
    return `… ${total} more (Overrun. limit 0. use --limit/--offset)`;
  }
  if (offset > total) {
    return `… ${total} more (Overrun. ${offset} > ${total}. use --limit/--offset)`;
  }
  return `… ${total} more (Overrun. ${offset} >= ${total}. use --limit/--offset)`;
}

export function truncationTail(
  shown: number,
  total: number,
  offset: number,
  limit: number
): string {
  if (shown === 0 && total > 0) return overrunTail(offset, total, limit);
  if (shown >= total) return '';
  return `… ${total - shown} more (showing ${offset + 1} to ${offset + shown} of ${total}; use --limit/--offset)`;
}

export function formatList(
  lines: string[],
  total: number,
  offset: number,
  limit: number
): string {
  const body = lines.length > 0 ? lines.join('\n') : '(none)';
  const tail = truncationTail(lines.length, total, offset, limit);
  return tail ? `${body}\n${tail}` : body;
}

export function enforceReplyBudget(text: string): string {
  if (text.length <= DEFAULT_MAX_CHUNK_CHARS) return text;
  const size = text.length.toLocaleString('en-US');
  const limit = DEFAULT_MAX_CHUNK_CHARS.toLocaleString('en-US');
  return `Reply too large (${size} chars; limit ${limit}). Narrow with --limit/--status, or use the drone-swarm CLI for bulk export.`;
}
````

`enforceReplyBudget` takes no `json` argument. The budget applies to JSON output too, so the function does not branch on the format.

### Step 3 — coder — Update the commands

Edit `drone-gateway/src/console/commands.ts`. Depends on: Steps 1, 2.

Add the import:

```ts
import { DEFAULT_LIST_LIMIT } from './limits.js';
```

Add this helper near `intFlag`:

```ts
function paginate<T>(
  rows: T[],
  flags: Record<string, string | boolean>
): { page: T[]; offset: number; limit: number; total: number } {
  const limit = Math.max(0, intFlag(flags, 'limit') ?? DEFAULT_LIST_LIMIT);
  const offset = Math.max(0, intFlag(flags, 'offset') ?? 0);
  return {
    page: rows.slice(offset, offset + limit),
    offset,
    limit,
    total: rows.length,
  };
}
```

Change `swarm.session.list` to:

```ts
{
  name: 'swarm.session.list',
  description: 'List swarm sessions',
  usage:
    'swarm.session.list [--status <s>] [--limit <n>] [--offset <n>] [--include-archived] (default limit 50)',
  valueFlags: ['status', 'limit', 'offset'],
  run: async ({ flags, json, api }) => {
    const limit = intFlag(flags, 'limit') ?? DEFAULT_LIST_LIMIT;
    const offset = Math.max(0, intFlag(flags, 'offset') ?? 0);
    const raw = await api.listSessions({
      status: flagStr(flags, 'status'),
      limit,
      offset,
      includeArchived: flags['include-archived'] === true,
    });
    if (json) return formatJson(raw);
    const rec = asRec(raw);
    const rows = asArray(rec.sessions);
    const total = typeof rec.count === 'number' ? rec.count : rows.length;
    const lines = rows.map(value => {
      const session = asRec(value);
      const owner = session.personaId
        ? ` (${scalar(session.personaId)})`
        : '';
      return `${scalar(session.id)} — ${scalar(session.status)}${owner}`;
    });
    return formatList(lines, total, offset, limit);
  },
},
```

Change `swarm.persona.list` to:

```ts
{
  name: 'swarm.persona.list',
  description: 'List global personas',
  usage: 'swarm.persona.list [--limit <n>] [--offset <n>] (default limit 50)',
  valueFlags: ['limit', 'offset'],
  run: async ({ flags, json, api }) => {
    const raw = await api.listPersonas();
    if (json) return formatJson(raw);
    const rows = asArray(raw);
    const { page, offset, limit, total } = paginate(rows, flags);
    return formatList(page.map(personaLine), total, offset, limit);
  },
},
```

Change `swarm.skill.list` in the same way, but call `api.listSkills()` and map with `skillLine`.

Change `swarm.beacon.list` in the same way, but call `api.listBeacons()` and map with `beaconLine`.

### Step 4 — coder — Add the budget seam

Edit `drone-gateway/src/surfaces/swarm-console.ts`. Depends on: Step 2.

Add the import:

```ts
import { enforceReplyBudget } from '../console/format.js';
```

Change the success return:

```ts
const response = await command.run({
  positionals: parsed.positionals,
  flags: parsed.flags,
  json: parsed.json,
  api: ctx.swarm,
});
return { response: enforceReplyBudget(response), handled: true };
```

### Step 5 — coder — Coordinator: archived default and limit 0

Edit `drone-coordinator/src/routes/swarm.ts`. Depends on: none.

Add this module-level helper:

```ts
function resolveSessionExclude(query: {
  status?: string;
  exclude?: string;
  includeArchived?: string;
}): string | undefined {
  if (query.exclude) return query.exclude;
  if (query.status) return undefined;
  if (query.includeArchived) return undefined;
  return 'archived';
}
```

Change the `/sessions` route:

```ts
app.get<{
  Querystring: {
    status?: string;
    exclude?: string;
    includeArchived?: string;
    sortBy?: 'createdAt' | 'updatedAt';
    sortDirection?: 'ASC' | 'DESC';
    limit?: string;
    offset?: string;
  };
}>('/sessions', async (request, reply) => {
  const { status, sortBy, sortDirection, limit, offset } = request.query;
  const exclude = resolveSessionExclude(request.query);
  const sessions = db.listSwarmSessions({
    status,
    exclude,
    sortBy,
    sortDirection,
    limit: limit !== undefined ? Number(limit) : undefined,
    offset: offset !== undefined ? Number(offset) : undefined,
  });
  const totalCount = db.countSwarmSessions({ status, exclude });
  return reply.send({ sessions, count: totalCount });
});
```

Edit `drone-coordinator/src/db/swarm-sessions.ts`. Change the limit guard in `listSwarmSessions`:

```ts
if (options?.limit !== undefined) {
  query += ' LIMIT ?';
  params.push(options.limit);
}
```

### Step 6 — coder — Beacon proxy forwards includeArchived

Edit `drone-beacon/src/routes/sessions.ts`. Depends on: Step 5 for end-to-end behavior.

Add `includeArchived` to the `Querystring` type. Forward it:

```ts
if (request.query.includeArchived)
  query.includeArchived = request.query.includeArchived;
```

### Step 7 — coder — mcp-swarm exposes includeArchived

Edit `mcp-swarm/src/mapping.ts`. Depends on: Step 5.

Add this property to the `swarm.session.list` `paramSchema.properties` object:

```ts
includeArchived: {
  type: 'string',
  description: 'Set to include archived sessions (hidden by default).',
},
```

### Step 8 — tester — Gateway tests

Depends on: Steps 1–4.

Update `drone-gateway/test/console-format.test.ts`:

- Change all `truncationTail` and `formatList` calls to the new signatures.
- Keep the complete-page case: `truncationTail(5, 5, 0, 50)` returns `''`.
- Add a middle-page case: `truncationTail(50, 2384, 0, 50)` returns `… 2334 more (showing 1 to 50 of 2384; use --limit/--offset)`.
- Add an overrun case: `truncationTail(0, 2384, 3000, 50)` returns `… 2384 more (Overrun. 3000 > 2384. use --limit/--offset)`.
- Add an offset-equals-total case: `truncationTail(0, 2384, 2384, 50)` returns `… 2384 more (Overrun. 2384 >= 2384. use --limit/--offset)`.
- Add a limit-0 case: `truncationTail(0, 2384, 0, 0)` returns `… 2384 more (Overrun. limit 0. use --limit/--offset)`.
- Add an empty-set case: `formatList([], 0, 0, 50)` returns `(none)`.
- Add a budget case: `enforceReplyBudget('x'.repeat(20_001))` contains `Reply too large`; `enforceReplyBudget('ok')` returns `'ok'`.

Update `drone-gateway/test/console-commands.test.ts`:

- Change the "list ignores non-numeric limit" case. It now expects `limit: 50` and `offset: 0` and `includeArchived: false`.
- Add a default-page case: `swarm.session.list` with no flags calls `listSessions` with `{ status: undefined, limit: 50, offset: 0, includeArchived: false }`.
- Add an `--include-archived` case: the call carries `includeArchived: true`.
- Add a persona paging case: 60 personas with `--limit 10` returns 10 lines and the tail `… 50 more (showing 1 to 10 of 60; use --limit/--offset)`.

Add a case to `drone-gateway/test/swarm-console-surface.test.ts`:

- A command that returns a 20,001-character string is refused with a reply that contains `Reply too large`.

### Step 9 — tester — Coordinator tests

Depends on: Step 5.

Add cases to `drone-coordinator/test/routes/swarm.test.ts`:

- `GET /sessions` with no query excludes archived sessions from `sessions` and from `count`.
- `GET /sessions?includeArchived=1` includes archived sessions.
- `GET /sessions?status=archived` includes archived sessions.
- `GET /sessions?limit=0` returns an empty `sessions` array.

Add a case to `drone-coordinator/test/db.test.ts`:

- `listSwarmSessions({ limit: 0 })` returns no rows.

### Step 10 — tester — Beacon and mcp-swarm tests

Depends on: Steps 6, 7.

Add a case to `drone-beacon/test/sessions.test.ts`:

- `GET /sessions?includeArchived=1` forwards `includeArchived: '1'` to the coordinator client.

Add a case to `mcp-swarm/test/mapping.test.ts`:

- The `swarm.session.list` path builder puts `includeArchived` in the querystring.

### Step 11 — coder — Write ADR 308 and the changeset

Depends on: Steps 1–10.

Write `docs/adr/308-gateway-console-list-paging-and-reply-budget.md`. Follow the sibling ADRs 305, 306, and 307. The ADR records: the context (BUG-006), decisions D1 to D12, the consequence for `mcp-swarm` and `/swarm-session list`, and the test list. Add a row to `docs/adr/index.md`.

Write `.changeset/bug-006-console-list-paging.md`:

```md
---
'drone-gateway': patch
'drone-coordinator': patch
---

drone-gateway: the swarm-console list commands now page by default (50 rows) and refuse a reply larger than 20,000 characters. `swarm.session.list` hides archived sessions unless `--include-archived` is given.
drone-coordinator: `GET /api/sessions` hides archived sessions by default. Use `?includeArchived=1` to include them. A `limit` of 0 now returns no rows.
```

### Step 12 — reviewer — Review the change

Depends on: Steps 1–11.

Check every item in the Validation criteria section. Report each failure with a file and a line.

### Step 13 — coder — Run the validation

Run every gate in the Validation criteria section. Fix all failures. Repeat until all gates pass.

## Validation criteria

All of the items below must pass.

1. **LSP.** The language server reports no errors and no warnings for every changed file.
2. **Lint.** `pnpm run lint` passes with no errors.
3. **Build.** `pnpm -r run build` passes with no errors.
4. **Test typecheck.** `tsc -p tsconfig.test.json` passes. A build and a test run do not type-check test files.
5. **Fast tests.** `pnpm run test` passes.
6. **Default page size.** `swarm.session.list` with no flags calls the coordinator with `limit: 50`. A test proves this.
7. **Client paging.** `swarm.persona.list --limit 10` on 60 personas prints 10 lines and the tail `… 50 more (showing 1 to 10 of 60; use --limit/--offset)`.
8. **Tail fires.** A test proves that an unpaged list over the default size prints the tail. A test proves that the old dead hint is gone.
9. **Overrun.** A test proves each overrun form: `limit 0`, `{offset} > {total}`, and `{offset} >= {total}`.
10. **Budget.** A reply over 20,000 characters is refused with a message that contains `Reply too large`. A reply at or under 20,000 characters is sent unchanged.
11. **Budget covers JSON.** A `--json` reply over 20,000 characters is refused.
12. **Archived default.** `GET /api/sessions` with no query hides archived sessions from `sessions` and from `count`.
13. **Archived opt-out.** `GET /api/sessions?includeArchived=1` includes archived sessions. `GET /api/sessions?status=archived` includes them. `GET /api/sessions?exclude=processed` uses the given exclude.
14. **Limit 0.** `listSwarmSessions({ limit: 0 })` returns no rows. `GET /api/sessions?limit=0` returns an empty array.
15. **Help text.** `swarm.help` shows the default page size for all four list commands.
16. **Records.** ADR 308 exists. `docs/adr/index.md` has the row. The changeset exists.
17. **No dead code.** No unused variables. No unused imports. No fluff comments.

## Notes for the executor

- The `drone-gateway` test `console-commands.test.ts` asserts the old buggy behavior. Change it. A test that asserts the bug is not a gate.
- After you change a shared type, run `pnpm -r run build` before you trust the language server. The dependent packages read the built `dist/`.
- Run the linter last. The linter runs prettier. Prettier reformats the files. Re-read a file before you edit it again.
- This project checks in `.drone-agent` contents. Commit the ADR, the plan memory, and the insights together with the code. Do not commit them to `main`.

## Completion summary (executed 2026-12-09, commit 85c81f4a on rc/beta-1)

All 13 steps executed. Every step landed as written; one plan gap was filled.

**Delivered:**
- New `drone-gateway/src/console/limits.ts` with `DEFAULT_LIST_LIMIT = 50`.
- `drone-gateway/src/console/format.ts`: rewritten `truncationTail(shown, total, offset, limit)`,
  `formatList(...)`, new `overrunTail` (limit 0 / offset > total / offset >= total), and
  `enforceReplyBudget` (refuses > 20,000 chars, reuses `DEFAULT_MAX_CHUNK_CHARS`).
- `drone-gateway/src/console/commands.ts`: shared `paginate` helper; all four `*.list` commands gain
  `--limit`/`--offset` in `valueFlags`; `swarm.session.list` pages on the server, adds
  `--include-archived`, defaults `limit: 50`.
- `drone-gateway/src/surfaces/swarm-console.ts`: budget enforced once after `command.run`.
- `drone-coordinator/src/routes/swarm.ts`: new `resolveSessionExclude` helper; `GET /sessions` hides
  archived by default, honors `includeArchived`, explicit `status`/`exclude`; `limit: 0` passes through.
- `drone-coordinator/src/db/swarm-sessions.ts`: `listSwarmSessions` honors `limit: 0`.
- `drone-beacon/src/routes/sessions.ts`: proxy forwards `includeArchived`.
- `mcp-swarm/src/mapping.ts`: `swarm.session.list` schema exposes `includeArchived`.
- Tests: 2 new in console-format, 3 new in console-commands, 2 new in swarm-console-surface (budget +
  oversize JSON), 4 new in coordinator routes, 1 new in coordinator db, 1 new in beacon, 1 new in mcp-swarm.
- `docs/adr/308-gateway-console-list-paging-and-reply-budget.md` + index row;
  `.changeset/bug-006-console-list-paging.md`.

**Plan gap filled (deviation, judged necessary):** Step 3's `swarm.session.list` snippet passes
`includeArchived` to `api.listSessions`, but neither the `SwarmApi` interface
(`drone-gateway/src/console/swarm-api.ts`) nor its implementation
(`drone-gateway/src/coordinator-client.ts`) declared that key. Added `includeArchived?: boolean` to both
and made the client emit `includeArchived=1` in the querystring. Without this the change would not
typecheck and the console opt-out (D6) would be inert.

**Validation:** all 17 criteria pass. `pnpm -r run build`, `pnpm run typecheck` (incl. `tsconfig.test.json`),
`pnpm run lint`, and `pnpm run test` (5026 passed, 19 skipped) all green; LSP clean.

**Criteria 11 and 15 had no test in Step 8's list** (budget-covers-JSON, help-text default). Added
`refuses an oversize --json reply` (surface test) and `names the default page size for every list command`
(console-commands test) to close them. The help-text test asserts the shared tokens separately, because
`swarm.session.list`'s usage carries `[--include-archived]` between `[--offset <n>]` and the default.

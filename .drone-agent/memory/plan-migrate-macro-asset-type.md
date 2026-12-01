---
key: plan-migrate-macro-asset-type
tags:
  - plan
  - migration
  - macros
  - drone-migrate
  - drone-beacon
  - ADR-286
  - swarm
created: 2026-12-01T00:06:31.062Z
updated: 2026-12-01T00:06:31.062Z
---

---

key: plan-migrate-macro-asset-type
tags: [plan, migration, macros, drone-migrate, drone-beacon, ADR-286, swarm]
created: 2026-11-30T19:05:00.000Z
updated: 2026-11-30T19:05:00.000Z
---

# Plan — Macro asset type for the migration CLI (`drone-migrate`)

**Status**: Ready for execution. Use a feature branch (for example `feat/migrate-macro-asset`).
**Executor**: persona `code`. One reviewer pass at the end.

## 1. Summary — what and why

A macro is a user-authored slash command. It is defined in a `.macro` file. The macros plugin
replays the macro steps. A macro is a flat asset. It has no owner.

ADR 284 made macros a swarm asset type. The coordinator stores them. The beacon mirrors them. The
agent loads them. But the migration CLI (`drone-migrate` and `drone-agent migrate`) does not know
the `macro` type. So a local `.macro` file cannot be promoted to the swarm with the CLI.

This plan adds `macro` to the migration CLI. It gives the type full parity. A macro can be listed,
promoted, pulled back, and batch-migrated. This matches persona, skill, insight, principle, and wiki.

This plan also fixes one beacon bug. The beacon pushes a delete to the coordinator only when the row
scope is `local`. So a delete of a coordinator-scoped row does not propagate. The next sync restores
the row. The CLI would report success and then the macro would return. This plan relaxes the delete
guard. See D6, D8, and Phase 2.

The server side already exists. The coordinator `POST/GET/PUT/DELETE /api/macros` routes exist. The
beacon `POST/GET/PUT/DELETE /macros` routes exist. This plan changes the agent CLI and one beacon
rule. It does not change the coordinator.

## 2. Decisions (locked with the user)

- **D1 — Full parity.** The CLI supports `list`, `promote`, `demote` (`--pull`), and `batch`
  (`--from`) for macros. This matches every other asset type.
- **D2 — Id comes from the body, not the file name.** The ID is the macro command, without the
  leading slash. Get it by parsing the file: `macroId(parseMacroFile(content, path).command)`.
  The macros loader keys by the command and ignores the file name. The server `buildMacroRow`
  requires `id === command in body`. So the ID must come from the body. Lookup scans the directory
  and parses each `*.macro`. Dedupe by command, first wins. Warn (do not fail) when a file name does
  not match its command. `--id X` resolves by parsed command. Demote writes `<id>.macro`.
- **D3 — Local location.** `<base>/.drone-agent/macros/<id>.macro`. `<base>` is the project dir for
  `project` scope and the home dir for `user` scope. This matches the macros loader.
- **D4 — Payload.** `{ id, body }`. `body` is the raw `.macro` file text. There is no frontmatter
  wrapper. `id` is the command without the leading slash.
- **D5 — Endpoint.** `getBeaconEndpoint('macro')` returns `/macros`.
- **D6 — Surface the server error.** `postBeaconAsset`, `putBeaconAsset`, and `deleteBeaconAsset`
  return the parsed server error body. The migrate code puts the reason into `MigrateResult.error`.
  Do not pre-validate locally. The reserved-name rule and the body rule stay on the server.
- **D7 — Not persona-ownable.** No `--persona-id` path for macros. This follows ADR 284 D5.
- **D8 — Beacon delete propagation.** Relax the DELETE push guard in three beacon route modules
  (`macros.ts`, `skills.ts`, `personas.ts`). A delete of a coordinator-scoped row then propagates to
  the coordinator. Leave the POST and PUT guards unchanged. Keep the `personaId` guard in skills.
  Owned skills stay private.
- **D9 — Docs and tests.** Update the `--type` help text. Add CLI tests. Add beacon tests. Write a
  new ADR (286). Update ADR 284 and `docs/agents/swarm-plugin.md`.

## 3. Data shapes (already exist — do not change)

`drone-core`:

```ts
export type Macro = {
  id: string; // command name without the leading slash
  description: string; // derived from the body by the server
  body: string; // raw .macro file text
  scope: 'local' | 'coordinator';
  createdAt: number;
  updatedAt: number;
};

export type CreateMacroRequest = { id: string; body: string };
```

`parseMacroFile(content, filePath)` returns `DroneMacroDefinition` with `command` (with the leading
slash) and `description`. `macroId(command)` removes the leading slash.

## 4. Order of work and dependencies

1. Phase 1 changes the agent migration service. It is the base. Do it first.
2. Phase 2 changes the beacon delete guards. It is independent of Phase 1.
3. Phase 3 adds the tests. It needs Phase 1 and Phase 2.
4. Phase 4 writes the docs. It needs the code to be final.
5. Run `pnpm -r run build` after Phase 1. Dependent packages read `drone-core` from `dist/`.

---

## Phase 1 — Agent migration service [agent: code]

### Step 1 — Add `macro` to the asset type

**File**: `drone-agent/src/runtime/migration/types.ts`

Change the union:

```ts
export type AssetType =
  'persona' | 'skill' | 'insight' | 'principle' | 'wiki' | 'macro';
```

### Step 2 — Add the macro path helpers

**File**: `drone-agent/src/runtime/migration/paths.ts`

Add a `MACRO_DIR` constant and two functions:

```ts
const MACRO_DIR = 'macros';

export function getMacroDir(scope: 'project' | 'user'): string {
  return path.join(getLocalBaseDir(scope), CONFIG_DIR, MACRO_DIR);
}

export function getMacroFilePath(
  scope: 'project' | 'user',
  id: string
): string {
  return path.join(getMacroDir(scope), `${id}.macro`);
}
```

### Step 3 — Add the macro scan helpers

**New file**: `drone-agent/src/runtime/migration/macros.ts`

This file has the one rule for macro identity. Do not write the rule twice.

```ts
/**
 * Migration Service — local macro file helpers.
 *
 * A macro id comes from the file body, not the file name. The loader keys by
 * the command and ignores the file name. So the migration code must parse each
 * file to find its command.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { macroId, parseMacroFile } from 'drone-core';
import { getMacroDir } from './paths.js';
import type { LocalScope } from './types.js';

export type LocalMacro = {
  /** Command name without the leading slash. */
  id: string;
  description: string;
  /** Raw .macro file text. */
  body: string;
  filePath: string;
  /** File name, for a name/command mismatch warning. */
  fileName: string;
};

/** Read every valid `*.macro` file in a local scope. Dedupe by command, first wins. */
export async function scanLocalMacros(
  scope: LocalScope
): Promise<LocalMacro[]> {
  const dir = getMacroDir(scope);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const macros: LocalMacro[] = [];
  for (const entry of entries) {
    if (!entry.endsWith('.macro')) continue;
    const filePath = path.join(dir, entry);
    const body = await readFile(filePath, 'utf-8');
    let command: string;
    let description: string;
    try {
      const parsed = parseMacroFile(body, filePath);
      command = parsed.command;
      description = parsed.description;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`Skipping invalid macro file "${filePath}": ${message}`);
      continue;
    }
    const id = macroId(command);
    if (id !== entry.slice(0, -'.macro'.length)) {
      console.warn(
        `Macro file "${entry}" declares command "/${id}"; the id comes from the command.`
      );
    }
    if (seen.has(id)) continue;
    seen.add(id);
    macros.push({ id, description, body, filePath, fileName: entry });
  }
  return macros;
}

/** Find one local macro by its command id. */
export async function findLocalMacro(
  scope: LocalScope,
  id: string
): Promise<LocalMacro | undefined> {
  const macros = await scanLocalMacros(scope);
  return macros.find(m => m.id === id);
}
```

### Step 4 — Return the server error from the beacon client

**File**: `drone-agent/src/runtime/migration/beacon-client.ts`

Add a result type and one helper:

```ts
export type BeaconWriteResult = { ok: true } | { ok: false; error: string };

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.length > 0) {
      return data.error;
    }
  } catch {
    // The body is not JSON. Use the status below.
  }
  return `HTTP ${res.status}`;
}
```

Change `getBeaconEndpoint` to add the macro case:

```ts
    case 'macro':
      return '/macros';
```

Change `postBeaconAsset`, `putBeaconAsset`, and `deleteBeaconAsset` to return
`Promise<BeaconWriteResult>`:

```ts
export async function postBeaconAsset(
  type: AssetType,
  body: Record<string, unknown>,
  scope?: SwarmScope,
  beaconHost?: string,
  beaconPort?: number
): Promise<BeaconWriteResult> {
  const baseUrl = getBeaconUrl(beaconHost, beaconPort);
  const endpoint = getBeaconEndpoint(type);
  const payload = scope ? { ...body, scope } : body;
  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
```

Make the same change to `putBeaconAsset` and `deleteBeaconAsset`.

**Important**: sweep every caller after this change. The callers are `promote.ts`, `demote.ts`, and
`wiki.ts`. Update each one to read `result.ok` and to use `result.error`.

### Step 5 — Add the macro branch to promote

**File**: `drone-agent/src/runtime/migration/promote.ts`

Add `findLocalMacro` to the imports. In the file-path block, add a macro branch:

```ts
    } else if (type === 'macro') {
      const found = await findLocalMacro(fromScope, id);
      if (!found) {
        return {
          success: false,
          assetType: type,
          assetId: id,
          fromScope,
          toScope,
          error: `Local macro not found: ${id}`,
        };
      }
      filePath = found.filePath;
    } else {
      return { /* Unsupported asset type for promotion: ${type} */ };
    }
```

In the payload block, add:

```ts
    } else if (type === 'macro') {
      payload = { id, body: content };
    }
```

In the POST block, add `macro` to the guard:

```ts
if (type === 'persona' || type === 'skill' || type === 'macro') {
  const result = await postBeaconAsset(
    type,
    payload,
    toScope,
    options.beaconHost,
    options.beaconPort
  );
  if (!result.ok) {
    return {
      success: false,
      assetType: type,
      assetId: id,
      fromScope,
      toScope,
      error: `Failed to post ${type} to ${toScope}: ${result.error}`,
    };
  }
}
```

Use the same `result.error` shape for the insight and principle post loops. Add `findLocalMacro`
to the imports from `./macros.js`.

### Step 6 — Add the macro branch to demote

**File**: `drone-agent/src/runtime/migration/demote.ts`

Add `getMacroFilePath` to the path imports. In the content block, add:

```ts
    } else if (type === 'macro') {
      filePath = getMacroFilePath(toScope, id);
      content = String(data.body ?? '');
    } else {
      return { /* Unsupported asset type for demotion: ${type} */ };
    }
```

There is no frontmatter. Write the raw body.

Add a collision check after the file write. Call a helper:

```ts
await warnOnMacroCollision(toScope, id, filePath);
```

Add the helper in `macros.ts`:

```ts
/** Warn when two files in one directory resolve to the same command. */
export async function warnOnMacroCollision(
  scope: LocalScope,
  id: string,
  writtenPath: string
): Promise<void> {
  const macros = await scanLocalMacros(scope);
  const others = macros.filter(m => m.id === id && m.filePath !== writtenPath);
  for (const other of others) {
    console.warn(
      `Macro "/${id}" already exists in ${other.fileName}; two files declare the same command.`
    );
  }
}
```

Update the `deleteBeaconAsset` call for `--move` to read `result.ok` and to use `result.error`.

### Step 7 — Add macros to the public API

**File**: `drone-agent/src/runtime/migration/public-api.ts`

Add `listLocalMacros` to the imports from `./listing.js`. In `listAllAssets`, add macros to the
local loop:

```ts
all.push(...(await listLocalMacros(scope)));
```

Add `'macro'` to the beacon type list:

```ts
  for (const type of [
    'persona', 'skill', 'insight', 'principle', 'wiki', 'macro',
  ] as AssetType[]) {
```

In `batchMigrate`, add a case:

```ts
      case 'macro':
        localAssets = await listLocalMacros(fromScope);
        break;
```

`migrateAsset` needs no macro-specific block. It sends macros to `promoteAsset` or `demoteAsset`.

### Step 8 — Add the local macro lister

**File**: `drone-agent/src/runtime/migration/listing.ts`

Add the import of `scanLocalMacros` from `./macros.js`. Add:

```ts
/** List all local macros in a given scope. The id comes from the file body. */
export async function listLocalMacros(scope: LocalScope): Promise<AssetInfo[]> {
  const macros = await scanLocalMacros(scope);
  return macros.map(m => ({
    type: 'macro',
    id: m.id,
    scope,
    name: `/${m.id}`,
    description: m.description,
    filePath: m.filePath,
  }));
}
```

### Step 9 — Update the CLI help text

**File**: `drone-agent/src/migrate.ts`

Change the `--type` help line:

```
  --type <type>                   Asset type (persona|skill|insight|principle|wiki|macro)
```

Add one example line:

```
  drone-migrate --type macro --id plan --to coordinator
```

### Step 10 — Confirm the barrel exports

**File**: `drone-agent/src/runtime/migration/index.ts`

No new export is needed. `AssetType` already includes the new member. If the new `LocalMacro`
type is useful to callers, export it. This is optional.

### Step 11 — Build and check the agent package

```bash
pnpm -r run build
```

Then run the LSP check on every changed file. Fix every error before Phase 2.

---

## Phase 2 — Beacon delete propagation [agent: code]

The rule is one rule. Change it in three modules. Keep the change small. Relax the DELETE guard
only. Do not change the POST guard. Do not change the PUT guard. Keep the `personaId` guard in
skills.

### Step 12 — Relax the macro delete guard

**File**: `drone-beacon/src/routes/macros.ts`

Change `pushDeleteMacroOnCoordinator`:

```ts
function pushDeleteMacroOnCoordinator(existing: Macro | undefined): void {
  if (!existing) return;
  const client = getCoordinatorClient();
  if (client) {
    client.deleteMacro(existing.id).catch(err => {
      logger.warn(`Failed to delete macro from coordinator: ${err}`);
    });
  }
}
```

The old guard was `if (!existing || existing.scope !== 'local') return;`.

### Step 13 — Relax the skill delete guard

**File**: `drone-beacon/src/routes/skills.ts`

Change `pushDeleteOnCoordinator`:

```ts
function pushDeleteOnCoordinator(existing: Skill | undefined): void {
  if (!existing || existing.personaId) return;
  const client = getCoordinatorClient();
  if (client) {
    client.deleteSkill(existing.id).catch(err => {
      logger.warn(`Failed to delete skill from coordinator: ${err}`);
    });
  }
}
```

The old guard was `if (!existing || existing.personaId || existing.scope !== 'local') return;`.
The `personaId` guard stays. An owned skill never syncs.

### Step 14 — Relax the persona delete guard

**File**: `drone-beacon/src/routes/personas.ts`

In the DELETE handler, change:

```ts
if (existing) {
  const client = getCoordinatorClient();
  if (client) {
    client.deletePersona(request.params.id).catch(err => {
      logger.warn(`Failed to delete persona from coordinator: ${err}`);
    });
  }
}
```

The old condition was `if (existing?.scope === 'local')`. Update the comment above it. Remove
"(only local scope)".

---

## Phase 3 — Tests [agent: test]

### Step 15 — Extend the migration test mock

**File**: `drone-agent/test/migration.test.ts`

The mock `fetch` already routes by the first path segment. `/macros` and `/macros/:id` work with
the existing generic branches. No mock change is needed. Confirm this before you add tests.

Add a helper:

```ts
async function createMacroFile(
  baseDir: string,
  id: string,
  description?: string,
  command?: string
): Promise<string> {
  const macrosDir = path.join(baseDir, '.drone-agent', 'macros');
  await mkdir(macrosDir, { recursive: true });
  const cmd = command ?? id;
  const content = `#! /${cmd} ${description ?? `Macro ${id}`}\n/help\n`;
  const filePath = path.join(macrosDir, `${id}.macro`);
  await writeFile(filePath, content, 'utf-8');
  return filePath;
}
```

### Step 16 — Add the migration tests

**File**: `drone-agent/test/migration.test.ts`

Add these cases:

- `listAllAssets` finds a local project macro. The `id` is the command. The `type` is `macro`.
- `listAllAssets` finds a local user macro.
- Promote a macro from project to beacon. The beacon stores the row. The payload has `body` and `id`.
- Promote a macro from user to beacon.
- Promote a macro to coordinator scope. `result.toScope` is `coordinator`.
- Pull a macro from beacon to project. The file `<id>.macro` is written. The file content has no
  frontmatter.
- Batch promote two macros from project to beacon.
- Promote fails when the local macro is absent. The error says `not found`.
- Promote fails with the server message when the server answers 400. Assert the error text contains
  the server message, not just `Failed to post`.
- The id comes from the body. Create a file `deploy.macro` whose body says `#! /ship`. The listed id
  is `ship`, not `deploy`.

### Step 17 — Update the beacon macro route test

**File**: `drone-beacon/test/macros-routes.test.ts`

The test at "does not push a coordinator-scoped macro" must change. Its `PUT` half still passes.
Its `DELETE` half inverts. Split the test:

- Keep a test that a `PUT` of a coordinator-scoped macro does not call `pushMacro`.
- Add a test that a `DELETE` of a coordinator-scoped macro DOES call `deleteMacro`.

### Step 18 — Add the beacon skill and persona delete tests

**File**: `drone-beacon/test/macros-routes.test.ts` (or `persona-owned-skill-routes.test.ts`)

Add:

- A `DELETE` of a coordinator-scoped global skill calls `deleteSkill`.
- A `DELETE` of an owned skill does NOT call `deleteSkill`.
- A `DELETE` of a coordinator-scoped persona calls `deletePersona`.

### Step 19 — Regression proof

Prove the new tests bite. Make a copy of each changed guard file in `/tmp`. Revert one guard.
Run the test. Show that the new test fails. Restore the guard. Run the test again. Show that it
passes. Do this for the macro guard.

**Do not use `git stash` on this host.** See `HOST.md`.

---

## Phase 4 — Documentation [agent: code]

### Step 20 — Write the ADR

**New file**: `docs/adr/286-migrate-macro-asset-type.md`

Content:

- **Context.** ADR 284 made macros a swarm asset. The migration CLI did not know the `macro` type.
  A local `.macro` file could not be promoted. The beacon also dropped a delete of a
  coordinator-scoped row, because the push guard tested `scope === 'local'`.
- **Decision.** State D1 to D8 from section 2.
- **Note.** The macro id comes from the parsed command, not the file name. The loader keys by the
  command. The server `buildMacroRow` requires `id === command`. So the file name is not the id.
- **Note.** The beacon delete guard now propagates a coordinator-scoped delete. The POST and PUT
  guards are unchanged.
- **Consequence.** A macro is now promotable, demotable, listable, and batch-migratable. The model
  still does not see macros.
- **Does not amend** ADR 284. It extends ADR 284. It follows ADR 020.

Use frontmatter in the shape of ADR 284. Add `related: [020-local-to-swarm-migration.md, 284-swarm-shared-macros.md]`.

### Step 21 — Update the ADR index and the related docs

1. **File**: `docs/adr/index.md` — add the row for 286.
2. **File**: `docs/adr/284-swarm-shared-macros.md` — add one sentence. Macros are now promotable and
   demotable with `drone-migrate`.
3. **File**: `docs/adr/020-local-to-swarm-migration.md` — add `macro` to the asset type list.
4. **File**: `docs/agents/swarm-plugin.md` — in the "Shared macros" section, add one sentence. State
   that `drone-migrate --type macro` promotes a local `.macro` file to the swarm.

### Step 22 — Update the vault (optional, or at ingest time)

Vault: `/home/unleet/Obsidian/drone-agent-project`.

1. Add the pointer stub `decisions/286-migrate-macro-asset-type.md`.
2. Add the 286 row to `decisions/index.md`.
3. Update `concepts/local-to-swarm-migration.md`. Add `macro` to the asset list.
4. Append an entry to `log.md`.

---

## Phase 5 — Validation [agent: test]

### Step 23 — Check the work against the validation criteria

Run every command in section 6. Do not mark the work done until all pass.

---

## 6. Validation criteria

All of these must pass.

1. **LSP** — no errors or warnings on every changed file. Use the connected TypeScript LSP. Run
   `pnpm -r run build` before the check, because dependent packages read `drone-core` from `dist/`.
2. **Build** — `pnpm -r run build` exits 0.
3. **Typecheck** — `pnpm typecheck` exits 0.
4. **Lint** — `pnpm run lint` exits 0. ESLint runs first, then Prettier. Prettier reformats files.
   Re-read every file before a later edit.
5. **Fast test suite** — `pnpm test` passes.
6. **Beacon tests** — `pnpm --filter drone-beacon test` passes.
7. **Regression proof** — the new delete-propagation test fails before the guard change and passes
   after. Use `/tmp` copies. Do not use `git stash`.
8. **Behaviour** — manual check, or covered by tests:
   - `drone-migrate --list` shows local macros.
   - `drone-migrate --type macro --id <id> --to beacon` promotes a local macro.
   - The beacon stores the row with `scope: 'local'`. The coordinator receives it after the sync.
   - `drone-migrate --pull --type macro --scope coordinator --to project` writes `<id>.macro`.
   - The written file has no frontmatter.
   - A macro file whose name differs from its command still lists with the command id.
   - A delete of a coordinator-scoped macro propagates to the coordinator.
9. **Error surfacing** — a promote of a reserved-name macro (for example `/exit`) shows the server
   message in the CLI output.
10. **Docs** — ADR 286 exists. The index row is present. ADR 284 and the swarm agent doc are
    updated.
11. **No model exposure** — no prompt fragment mentions macros. No macro tool exists. This plan does
    not change this. Confirm with a search for `macro` in the prompt-fragment renderers.
12. **Memory committed** — commit the new files on the feature branch. Do not commit to `main`.

## 7. Out of scope

- **Model awareness of macros.** Deferred. See ADR 284.
- **Persona-owned macros.** A macro has no owner. See ADR 284 D5.
- **Agent-authored swarm macros.** Only the coordinator UI and the migration CLI author shared
  macros. The agent runtime does not write a macro to the beacon.
- **A live push of macro changes to a running agent.** Refresh is pull only.
- **A coordinator-side change.** The coordinator routes and the coordinator DB do not change.

## 8. Key file list

**drone-agent**: `src/runtime/migration/types.ts`, `paths.ts`, `macros.ts` (new), `beacon-client.ts`,
`listing.ts`, `promote.ts`, `demote.ts`, `public-api.ts`, `src/migrate.ts`,
`test/migration.test.ts`.

**drone-beacon**: `src/routes/macros.ts`, `src/routes/skills.ts`, `src/routes/personas.ts`,
`test/macros-routes.test.ts`, `test/persona-owned-skill-routes.test.ts` (if used).

**docs**: `docs/adr/286-migrate-macro-asset-type.md` (new), `docs/adr/index.md`,
`docs/adr/284-swarm-shared-macros.md`, `docs/adr/020-local-to-swarm-migration.md`,
`docs/agents/swarm-plugin.md`.

**vault**: `decisions/286-migrate-macro-asset-type.md` (new stub), `decisions/index.md`,
`concepts/local-to-swarm-migration.md`, `log.md`.

---

## Execution summary (2026-12-01, branch `feat/swarm-shared-macros`)

**Status: COMPLETE.** All 23 steps executed; all validation criteria pass.

Phases 1-2 (code) were already present on disk at session start and were committed as `c1bd4773`.
This session finished Phases 3-5.

- **Phase 3 (tests):**
  - `drone-agent/test/migration.test.ts` - added a `createMacroFile` helper; a mock branch returning
    HTTP 400 `Macro id "exit" is reserved` for `POST /macros {id:'exit'}`; and 10 macro cases
    (list project macro; list user macro; promote project->beacon with a `{id, body}` payload; promote
    user->beacon; promote->coordinator; pull with no frontmatter; batch promote two; absent-macro error;
    server-message surfacing; id-from-body `deploy.macro`->`ship`). 36/36 pass.
  - `drone-beacon/test/macros-routes.test.ts` - split the old "does not push a coordinator-scoped macro":
    kept the PUT assertion (`pushMacro` not called) and added "propagates a coordinator-scoped macro
    delete" (`deleteMacro` called with the id). Added a `seedCoordinatorMacro` helper.
  - `drone-beacon/test/persona-owned-skill-routes.test.ts` - 3 new cases: coordinator-scoped global
    skill delete calls `deleteSkill`; owned-skill delete does NOT call `deleteSkill`; coordinator-scoped
    persona delete calls `deletePersona`.
  - **Step 19 regression proof** (no `git stash`): copied `drone-beacon/src/routes/macros.ts` to
    `/tmp/macros-guard-backup.ts`; reverted the guard to `!existing || existing.scope !== 'local'`;
    ran the beacon macro suite -> the new DELETE test FAILED (1 failed / 11 passed); restored the guard
    (`!existing`); suite green (12/12); file byte-identical to the backup.
- **Phase 4 (docs):** new `docs/adr/286-migrate-macro-asset-type.md`; row added to `docs/adr/index.md`;
  ADR 284 + ADR 020 updated; `docs/agents/swarm-plugin.md` "Shared macros" gained the migration-CLI
  sentence. Vault: new pointer stub `decisions/286-migrate-macro-asset-type.md`; `decisions/index.md`
  row + count 285->286; `index.md` count + Latest; `concepts/local-to-swarm-migration.md` macro entry +
  `--type macro` usage example; `log.md` entry.
- **Phase 5 (validation):** LSP clean; `pnpm -r run build` OK; `pnpm typecheck` OK; `pnpm run lint` OK;
  `pnpm test` **4860 passed / 19 skipped**; `pnpm --filter drone-beacon test` **575 passed**.
  No-model-exposure checked: no prompt fragment mentions a macro and no macro tool is registered (the
  swarm plugin's `DroneMacrosCapability`/`registerMacroProviders` wiring is capability plumbing, not a
  fragment).

**Notable:** the plan's `--list` O(number of macro files) parse note (D2) holds. No coordinator changes
were needed. Commit: `c1bd4773` (Phase 1/2) + the Phase 3-5 commit on `feat/swarm-shared-macros`.

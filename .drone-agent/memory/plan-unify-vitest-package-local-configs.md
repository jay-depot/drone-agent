---
key: plan-unify-vitest-package-local-configs
tags:
  - plan
  - testing
  - vitest
  - drone-swarm-common
  - wiki-storage
  - infrastructure
created: 2026-11-29T22:58:21.936Z
updated: 2026-11-29T22:58:21.936Z
---

---

key: plan-unify-vitest-package-local-configs
tags: [plan, testing, vitest, drone-swarm-common, wiki-storage, infrastructure]
created: 2026-11-29
updated: 2026-11-29
---

STATUS: ready for execution. Created 2026-11-29 on branch `feat/swarm-shared-macros`.

# Plan: stop tests from creating `drone-beacon/knowledge-base/` and `drone-coordinator/knowledge-base/`

## 1. What and why

**Defect.** Test runs create `drone-beacon/knowledge-base/` and `drone-coordinator/knowledge-base/`.

**Cause.** `drone-swarm-common` keeps the knowledge-base directory in module-global state
(`drone-swarm-common/src/wiki-storage.ts`, `let kbDir = './knowledge-base'`). The wiki routes read
this value through a **bare** import (`import('drone-swarm-common')`). The wiki tests set this value
through a **relative** import (`../../drone-swarm-common/src/index.js`). The root `vitest.config.ts`
aliases the bare name to source, so both specifiers use one module instance and the tests pass.

No package has its own vitest config. When vitest starts in a package directory, vitest applies its
own defaults, which do not carry the root aliases. Thus the relative import loads
`drone-swarm-common/src/`, and the bare import loads `node_modules/drone-swarm-common` -> `dist/`.
These are **two different module instances**. The test calls `setKnowledgeBaseDir()` on the first
instance; the route reads the default `./knowledge-base` from the second instance, relative to the
current directory (the package directory).

**Evidence.**

- `pnpm --filter drone-beacon test` -> 22 failures, and it writes `drone-beacon/knowledge-base/`.
- `pnpm --filter drone-coordinator test` -> 1 failure, and it writes `drone-coordinator/knowledge-base/`.
- Root `pnpm test` -> 4843 pass, no pollution.
- Probe: `setKnowledgeBaseDir === setKnowledgeBaseDir` is `false` in a package directory and `true` from the root.

**Result wanted.** A package-local test run must agree with the root test run. No test run must write
a `knowledge-base/` directory into the repository.

**History.** Old and recurring. Commit `29e8b80b` removed the polluted directories. Three project
insights (2026-08-21, 2026-09-26, 2026-09-27) describe the same cause. This plan fixes the cause,
not the symptom.

## 2. Locked decisions

| #   | Decision                                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Put the workspace alias map in one new shared module at the repository root. Give every package with a `test/` directory its own `vitest.config.ts` that uses this module. |
| D2  | Add a module-identity regression test in `drone-beacon/test/` and in `drone-coordinator/test/`.                                                                            |
| D3  | Store the knowledge-base directory on `globalThis` under a registered `Symbol` key.                                                                                        |
| D4  | Add `knowledge-base/` to `.gitignore`.                                                                                                                                     |
| D5  | Write ADR 285, update `AGENTS.md`, and add `docs/agents/testing.md`.                                                                                                       |
| D6  | Do not change the package `test` scripts. The root `pnpm test` stays the entrypoint.                                                                                       |

## 3. Important facts for the implementer

- The repository is a pnpm workspace. The branch is `feat/swarm-shared-macros`.
- The next ADR number is **285**.
- The packages that have a `test/` directory and need a new config: `drone-core`, `drone-common`,
  `drone-swarm-common`, `drone-beacon`, `drone-coordinator`, `drone-swarm`, `drone-agent`,
  `drone-gateway`, `mcp-swarm`.
- `drone-coordinator-ui` and `drone-swarm-project` already have configs. **Do not change them.**
  Their cross-package imports are type-only, so they are erased at build time and cannot cause this defect.
- **Alias ordering is mandatory.** Vitest matches an alias by prefix and uses the first match. A
  subpath entry must come **before** its base-package entry. If the base entry comes first, it
  swallows the subpath (ADR 189).
- `vitest` is version 5.
- The root `vitest.config.ts` `include` and `exclude` lists and the coverage block stay as they are.
  Only the `resolve.alias` block moves.
- `tsconfig.test.json` contains `"vitest.config.ts"`. It must also contain the new shared module and
  the new package configs. If it does not, typecheck ignores them.
- The root config sets `pool: 'forks'` and `maxWorkers: 1`. Keep this in the package configs.

## 4. Steps

Each step gives the agent type, the dependencies, the files, the instructions, and a code sample.

### Step 1 — Create the shared config module [coder]

Depends on: none.

File: `vitest.shared.ts` (new, at the repository root).

```ts
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type UserConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/*
 * Vitest matches an alias by prefix and uses the first match. A subpath entry
 * must come before its base package. If the base entry comes first, it
 * swallows the subpath (ADR 189).
 */
export const workspaceAliases: Record<string, string> = {
  'drone-swarm-common/wiki-storage': path.join(
    rootDir,
    'drone-swarm-common/src/wiki-storage.ts'
  ),
  'drone-swarm-common/spawner': path.join(
    rootDir,
    'drone-swarm-common/src/spawner.ts'
  ),
  'drone-swarm-common/tls': path.join(rootDir, 'drone-swarm-common/src/tls.ts'),
  'drone-core': path.join(rootDir, 'drone-core/src/index.ts'),
  'drone-common': path.join(rootDir, 'drone-common/src/index.ts'),
  'drone-swarm-common': path.join(rootDir, 'drone-swarm-common/src/index.ts'),
};

export function createNodeTestConfig(options: {
  include: string[];
  exclude?: string[];
  setupFiles?: string[];
  jsx?: boolean;
}): UserConfig {
  return defineConfig({
    ...(options.jsx
      ? { esbuild: { jsx: 'automatic', jsxImportSource: 'react' } }
      : {}),
    resolve: { alias: workspaceAliases },
    test: {
      include: options.include,
      ...(options.exclude ? { exclude: options.exclude } : {}),
      ...(options.setupFiles ? { setupFiles: options.setupFiles } : {}),
      environment: 'node',
      globals: false,
      pool: 'forks',
      maxWorkers: 1,
    },
  });
}
```

Notes:

- The comment is necessary. It records a non-obvious ordering rule.
- `createNodeTestConfig` returns one config shape. All node packages use it. This stops duplication.

### Step 2 — Rewire the root config [coder]

Depends on: Step 1.

File: `vitest.config.ts`.

Instruction:

1. Add the import `import { workspaceAliases } from './vitest.shared.js';`.
2. Replace the whole `resolve: { alias: { ... } }` block with `resolve: { alias: workspaceAliases },`.
3. Keep `esbuild`, `test.include`, `test.exclude`, `test.environment`, `test.setupFiles`,
   `test.globals`, `test.pool`, `test.maxWorkers`, and `test.coverage` unchanged.
4. Remove the now-unused `rootDir` constant if nothing else uses it. Keep `__dirname` only if it is
   still used.

Result at the top of the file:

```ts
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { workspaceAliases } from './vitest.shared.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  esbuild: {
    jsx: 'automatic',
    jsxImportSource: 'react',
  },
  resolve: {
    alias: workspaceAliases,
  },
  test: {
    // ... unchanged
  },
});
```

### Step 3 — Add the package-local configs [coder]

Depends on: Step 1.

Create one file in each of these nine packages: `drone-core`, `drone-common`, `drone-swarm-common`,
`drone-beacon`, `drone-coordinator`, `drone-swarm`, `drone-agent`, `drone-gateway`, `mcp-swarm`.

File name: `vitest.config.ts` inside the package directory.

For eight packages (`drone-core`, `drone-common`, `drone-swarm-common`, `drone-beacon`,
`drone-coordinator`, `drone-swarm`, `drone-gateway`, `mcp-swarm`), use this content:

```ts
import { createNodeTestConfig } from '../vitest.shared.js';

export default createNodeTestConfig({
  include: ['test/**/*.test.ts'],
});
```

For `drone-agent`, use this content:

```ts
import { createNodeTestConfig } from '../vitest.shared.js';

export default createNodeTestConfig({
  include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
  exclude: [
    '**/e2e-swarm.test.ts',
    '**/coordinator-sync.test.ts',
    'test/spawn.test.ts',
    '**/inter-agent.test.ts',
    '**/agent-beacon.test.ts',
    '**/subagent/dispatch.test.ts',
  ],
  setupFiles: ['test/setup-color.ts'],
  jsx: true,
});
```

Notes:

- The `drone-agent` `exclude` list copies the root config. These six files need Docker or an LLM. A
  package-local run must skip them.
- The `drone-agent` `setupFiles` entry loads `test/setup-color.ts`. That file sets `FORCE_COLOR=1`.
  Without it, the TUI color tests fail.
- The `drone-agent` `jsx: true` entry turns on the JSX transform for `.tsx` tests.
- Do **not** add a config to `drone-coordinator-ui` or `drone-swarm-project`.

### Step 4 — Add the new configs to the typecheck gate [coder]

Depends on: Steps 1 and 3.

File: `tsconfig.test.json`.

Instruction: in the `include` array, add these entries:

```jsonc
"vitest.shared.ts",
"drone-core/vitest.config.ts",
"drone-common/vitest.config.ts",
"drone-swarm-common/vitest.config.ts",
"drone-beacon/vitest.config.ts",
"drone-coordinator/vitest.config.ts",
"drone-swarm/vitest.config.ts",
"drone-agent/vitest.config.ts",
"drone-gateway/vitest.config.ts",
"mcp-swarm/vitest.config.ts",
```

Keep the existing `"vitest.config.ts"` entry.

### Step 5 — Store the knowledge-base directory on `globalThis` [coder]

Depends on: none.

File: `drone-swarm-common/src/wiki-storage.ts`.

Replace this block:

```ts
const DEFAULT_KB_DIR = './knowledge-base';

let kbDir = DEFAULT_KB_DIR;

export function setKnowledgeBaseDir(dir: string): void {
  kbDir = dir;
}

function getKbDir(): string {
  return kbDir;
}
```

with this block:

```ts
const DEFAULT_KB_DIR = './knowledge-base';

/*
 * The knowledge-base directory is process-wide state. Store it on globalThis
 * under a registered Symbol key. Then two copies of this module in one process
 * share one value. Without this, a second module instance keeps its own copy,
 * and a set call on one copy does not reach the other.
 */
const KB_DIR_KEY = Symbol.for('drone-swarm-common.knowledgeBaseDir');

const globalStore = globalThis as unknown as Record<symbol, string | undefined>;

export function setKnowledgeBaseDir(dir: string): void {
  globalStore[KB_DIR_KEY] = dir;
}

function getKbDir(): string {
  return globalStore[KB_DIR_KEY] ?? DEFAULT_KB_DIR;
}
```

Notes:

- `Symbol.for` uses a global registry. Two module instances agree on the key.
- `getKbDir()` keeps the default when no set call has run.

### Step 6 — Add the store-sharing unit test [tester]

Depends on: Step 5.

File: `drone-swarm-common/test/wiki-storage.test.ts`.

Add `readFile` to the existing `node:fs/promises` import. Add this test inside the
`describe('Wiki Storage', ...)` block:

```ts
it('shares the knowledge-base directory between separate module instances', async () => {
  const { writePage } = await import('../src/wiki-storage.js');
  const second = await import('../src/wiki-storage.js?second-instance');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'drone-wiki-shared-'));

  second.setKnowledgeBaseDir(dir);
  await writePage('shared-page', 'Shared Page', 'beacon', 'Body.');

  const written = await readFile(path.join(dir, 'shared-page.md'), 'utf-8');
  expect(written).toContain('Body.');

  await rm(dir, { recursive: true, force: true });
});
```

Notes:

- The `?second-instance` suffix makes vitest load a second module instance. This reproduces the real
  src-versus-dist split.
- The test asserts the outcome: a set call on one instance reaches the other instance.
- Verify that this test **fails** when Step 5 is reverted. This proves the test bites.

### Step 7 — Add the module-identity regression tests [tester]

Depends on: Step 3.

Create two files with the same content: `drone-beacon/test/module-identity.test.ts` and
`drone-coordinator/test/module-identity.test.ts`.

```ts
import { describe, expect, it } from 'vitest';

/*
 * The wiki routes read the knowledge-base directory through a bare
 * `drone-swarm-common` import. The wiki tests set it through a relative
 * source import. If these specifiers resolve to different module instances,
 * the set call does not reach the route, and a test run writes into an
 * in-repo knowledge-base/ directory. This test fails in that case.
 */
describe('drone-swarm-common module identity', () => {
  it('resolves the relative, bare, and subpath imports to one instance', async () => {
    const relative = await import('../../drone-swarm-common/src/index.js');
    const bare = await import('drone-swarm-common');
    const subpath = await import('drone-swarm-common/wiki-storage');

    expect(relative.setKnowledgeBaseDir).toBe(bare.setKnowledgeBaseDir);
    expect(subpath.setKnowledgeBaseDir).toBe(bare.setKnowledgeBaseDir);
  });
});
```

Notes:

- The three assertions cover the three specifier shapes in the codebase.
- Verify that this test **fails** from a package directory when the package config is absent. This
  proves the test bites.

### Step 8 — Ignore the pollution directory [coder]

Depends on: none.

File: `.gitignore`.

Add one line:

```
knowledge-base/
```

Reason: an in-repo `knowledge-base/` is always test pollution. Production knowledge bases live under
`~/.drone-beacon/` and `~/.drone-coordinator/` (ADR 042). This line stops `git add -A` from sweeping
pollution into a commit.

### Step 9 — Write ADR 285 and its index rows [coder]

Depends on: Steps 1 to 8.

File: `docs/adr/285-unified-vitest-workspace-aliases.md` (new).

Content:

- Title: "285: Unified vitest workspace aliases across package-local test runs".
- Status: Implemented.
- Context: the two-module-instance defect, the pollution, the recurrence (commit `29e8b80b`), and
  the three project insights.
- Decision: D1 to D6 from section 2 above. State the alias-ordering rule (subpath entries before the
  base entry, ADR 189).
- Consequences: package-local runs agree with the root run. `pnpm --filter <pkg> test` is now
  correct. The `globalThis` store makes the directory process-wide. `.gitignore` hides accidental
  pollution.
- Tests: the module-identity tests and the store-sharing test.

Also do these two tasks:

1. Add one row for ADR 285 to `docs/adr/index.md`. Follow the existing row format.
2. Add a pointer stub at
   `/home/unleet/Obsidian/drone-agent-project/decisions/285-unified-vitest-workspace-aliases.md`.
   Follow the format of the other stubs. The stub points to the ADR in `docs/adr/`. Do this only if
   the vault is available.

### Step 10 — Write the testing doc and update `AGENTS.md` [coder]

Depends on: Steps 1 to 8.

File: `docs/agents/testing.md` (new).

Content:

- How to run the fast suite: `pnpm test` at the repository root.
- How to run one package: `pnpm --filter <package> test`.
- The rule: every package with tests has a `vitest.config.ts`. It imports `vitest.shared.ts`. Then
  package-local resolution agrees with the root resolution.
- The alias-ordering rule from Step 1. Give the reason (ADR 189).
- The module-identity invariant. Give the reason (shared module-global state).

File: `AGENTS.md`.

Instruction: in the "Development Commands" table, change the `pnpm test` row description, and add
one sentence below the table:

```
`pnpm test` runs the whole suite from the repository root. To run one package, use `pnpm --filter <package> test`. Every package with tests has a `vitest.config.ts` that imports the shared alias map, so a package-local run resolves modules the same way the root run does. See `docs/agents/testing.md`.
```

Also add `docs/agents/testing.md` to the "Specialized Subsystems" list under "Architecture Overview".

### Step 11 — Final verification [review]

Depends on: all steps.

Check the whole work against section 5 (Validation criteria). Do not mark the work done until every
item passes.

## 5. Validation criteria

All items must pass.

**Static gates**

1. All LSP diagnostics are clean on every new and changed file.
2. `pnpm run lint` passes with zero errors.
3. `pnpm -r run build` passes with zero errors.
4. `pnpm run typecheck` passes with zero errors. This includes `tsc -p tsconfig.test.json`.

**Prove the typecheck gate covers the new files** 5. Run `npx tsc -p tsconfig.test.json --listFiles | grep vitest.shared.ts`. The output is non-empty. 6. Run `npx tsc -p tsconfig.test.json --listFiles | grep /drone-beacon/vitest.config.ts`. The output
is non-empty.

**Test gates** 7. `pnpm run test` passes. The count is 4843 passed, 19 skipped. 8. `pnpm --filter drone-beacon test` passes. Zero failures. 9. `pnpm --filter drone-coordinator test` passes. Zero failures. 10. `pnpm --filter drone-agent test` passes. Zero failures.

**Prove the fix** 11. After each command in items 7 to 10, run `ls -d */knowledge-base knowledge-base`. The output
shows no such directory. 12. `pnpm --filter drone-beacon test` no longer reports the 22 previous failures.
`pnpm --filter drone-coordinator test` no longer reports the previous failure.

**Prove the gates bite** 13. Comment out the alias block in `drone-beacon/vitest.config.ts`. Run
`pnpm --filter drone-beacon test`. The run fails, and it writes `drone-beacon/knowledge-base/`.
Restore the config. 14. Comment out the `second.setKnowledgeBaseDir(dir)` call in the Step 6 test. The test fails.
Restore the call. 15. Revert Step 5 in a temporary copy. The Step 6 test fails. Restore Step 5.

**Repository state** 16. `git status --porcelain` shows only the intended files. It shows no `knowledge-base/` directory. 17. `git check-ignore -v drone-beacon/knowledge-base/foo.md` reports the new `.gitignore` rule.

**Documentation** 18. `docs/adr/285-unified-vitest-workspace-aliases.md` exists. `docs/adr/index.md` has its row.
`docs/agents/testing.md` exists. `AGENTS.md` names `pnpm --filter <package> test`.

## 6. Out of scope

- The package `test` scripts do not change (D6).
- `pnpm -r run test` is not made into a supported command (D6).
- `drone-swarm-project` and `drone-coordinator-ui` configs do not change.
- `spawner.ts` and `tls.ts` in `drone-swarm-common` have the same shape of module-global state. They
  are not changed here. Note them as a follow-up.
- The flaky `drone-coordinator-ui` package-local test is a separate, pre-existing issue. It is not
  fixed here.

---

## EXECUTION SUMMARY (2026-11-29, branch `feat/swarm-shared-macros`)

STATUS: **DONE**. Every step executed. All 18 validation criteria pass. Committed as `59d62420`.

### What was delivered

- `vitest.shared.ts` (new, root): exports `workspaceAliases` + `createNodeTestConfig(options)`.
  Subpath entries listed **before** the base `drone-swarm-common` entry (ADR 189 prefix-first rule).
- Root `vitest.config.ts`: `resolve.alias` block replaced with `workspaceAliases`; `include`,
  `exclude`, `esbuild`, and `coverage` unchanged; unused `rootDir` removed.
- Nine new package-local `vitest.config.ts` files (drone-core, drone-common, drone-swarm-common,
  drone-beacon, drone-coordinator, drone-swarm, drone-agent, drone-gateway, mcp-swarm). The
  `drone-agent` config repeats the root exclude list, `setupFiles: ['test/setup-color.ts']`, and
  `jsx: true`. `drone-coordinator-ui` and `drone-swarm-project` unchanged.
- `tsconfig.test.json`: `vitest.shared.ts` + the nine new configs added to `include`.
- `drone-swarm-common/src/wiki-storage.ts`: KB dir stored on `globalThis` under
  `Symbol.for('drone-swarm-common.knowledgeBaseDir')`.
- `drone-swarm-common/test/wiki-storage.test.ts`: store-sharing test (forces a 2nd module instance
  via a query-string specifier).
- `drone-beacon/test/module-identity.test.ts` + `drone-coordinator/test/module-identity.test.ts`.
- `.gitignore`: `knowledge-base/`.
- `docs/adr/285-unified-vitest-workspace-aliases.md` + index row + Obsidian vault stub.
- `docs/agents/testing.md` (new) + `AGENTS.md` updates.

### Deviations from the plan (both plan bugs, caught by gates; TS compiler was truthful, LSP silent)

1. **`UserConfig` is not exported from `vitest/config` in vitest 5.** The plan's Step 1 sample used
   `type UserConfig`. Correct type is `ViteUserConfig` (vitest re-exports vite's `UserConfig` under
   the alias `ViteUserConfig`). `tsc -p tsconfig.test.json` caught it (`TS2305`).
2. **A query-string module specifier is not type-resolvable.** Step 6's literal
   `import('../src/wiki-storage.js?second-instance')` is `TS2307` under `tsc`. Fix: bind the
   specifier to a `const` first so TS types the import as `any`, while vitest still resolves it
   (`../src/wiki-storage.js?second-instance`) at runtime. LSP reported clean throughout; only the
   compiler caught this.

### Validation results (all pass)

- `pnpm run lint` — green (0 errors).
- `pnpm run typecheck` — green, incl. `tsc -p tsconfig.test.json`.
- `pnpm -r run build` — green.
- Typecheck gate covers the new files (items 5 + 6 verified via `--listFiles`).
- Root `pnpm test` — **4846 passed | 19 skipped** (plan said 4843 + 19; the +3 is the 3 new tests).
- `pnpm --filter drone-beacon test` — 571 passed.
- `pnpm --filter drone-coordinator test` — 657 passed.
- `pnpm --filter drone-agent test` — 2311 passed | 14 skipped.
- Zero `knowledge-base/` pollution after every run.
- Gates proven to bite: beacon config alias removed → 1 fail (item 13); `setKnowledgeBaseDir` call
  removed → store-sharing test fails `ENOENT` (item 14); Step 5 reverted → store-sharing test fails
  `ENOENT` (item 15). All restored.
- `git check-ignore -v drone-beacon/knowledge-base/foo.md` → `.gitignore:7:knowledge-base/`.

### Note on item 13 (pollution did not reappear)

The plan predicted item 13 would re-create `drone-beacon/knowledge-base/` when the alias block is
removed. It did not, because defence (b) — the Step 5 `globalThis` store — already drops the second
line of defence in place. The test still fails (module-identity test), so the gate bites. This is the
expected interaction of doing "both defences" (user-approved).

### Follow-ups (out of scope, unchanged)

- `drone-swarm-common/src/spawner.ts` (`spawnerConfig`, `spawnDb`) and `src/tls.ts` (`logger`) hold
  module-global state of the same shape — candidates for the `globalThis` store treatment.
- The flaky `drone-coordinator-ui` package-local suite is still the pre-existing issue.
- Package `test` scripts remain inconsistent (D6); root `pnpm test` remains the entrypoint.

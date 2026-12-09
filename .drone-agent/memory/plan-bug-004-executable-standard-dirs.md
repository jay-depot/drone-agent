---
key: plan-bug-004-executable-standard-dirs
tags:
  - plan
  - bug-004
  - g6
  - g8
  - drone-core
  - executable-resolution
  - path
  - systemd
  - cron
  - gateway
  - beacon
created: 2026-12-09T22:02:56.649Z
updated: 2026-12-09T22:13:33.557Z
---

# Plan — BUG-004: bare-name executable resolution fails under systemd/cron PATHs (G6/G8)

## Summary

A bare command name resolves only against the invoking process's `PATH`. Under a
systemd user unit or a cron job, `PATH` is small and does not contain `~/.local/bin`.
Two production incidents share this cause:

1. **G8.** The gateway config had `"agentPath": "drone-agent"`. The spawn failed
   with `Unable to resolve executable "drone-agent" from PATH.` In a passive room,
   the operator saw silence.
2. **G6.** `swarm-notify` (external project `~/drone-workspace/swarm-tools`) spawned
   the bare name `drone-gateway-inject`. Delivery got `ENOENT` and the transport
   swallowed it. All notifications stopped without an error.

This plan makes the shared resolver `resolveDroneExecutable` fall back to the
standard install locations. It also removes dead code and corrects stale docs.

**The defect is not fixed upstream.** Only deployment-side workarounds exist today.

## Selections (explicit)

- The fix is in `drone-core/src/utils.ts`, in `resolveDroneExecutable`. All
  product call sites inherit it. They are: `drone-agent` subagent
  (`plugins/subagent/plugin.ts:150`), `drone-beacon` startup (`index.ts:409`),
  `drone-gateway` `LocalSpawnBackend` (`local-spawn-backend.ts:72`), and
  `drone-gateway` `spawnOnce` (`inject/spawn-once.ts:43`).
- `commandExistsOnPath` keeps its behaviour. It is a pure PATH check. The LSP
  plugin (`server.ts`, `installer.ts`, `server/spawn-resolution.ts`) and the
  lightpanda plugin (`index.ts`) use it. Only its internal loop is refactored to
  share a helper. Its public result does not change.
- The resolution order is: PATH lookup; then the standard install directories
  (only for a bare name); then `fallbackArgv1`; then throw.
- The standard directories stay in this order:
  - All platforms: `dirname(process.execPath)`, then `~/.local/bin`.
  - Linux: then `$PNPM_HOME/bin` (default `~/.local/share/pnpm/bin`), then
    `/usr/local/bin`.
  - macOS: then `$PNPM_HOME/bin` (default `~/Library/pnpm/bin`), then
    `/usr/local/bin`, then `/opt/homebrew/bin`.
  - Windows: then `($PNPM_HOME || %LOCALAPPDATA%\pnpm)\bin`, then `%APPDATA%\npm`.
- The directory list is a pure, exported function `defaultStandardDirs`. It
  computes the list in the current process. It does not shell out and does not
  read `PATH`. All inputs are injectable for tests.
- All three platforms are included now. Unit tests inject `platform` and `env`.
  Spawning on Windows and macOS stays untested, as it is today.
- The error message keeps the marker `Unable to resolve executable`. It now
  names the `PATH` in effect and names the absolute-path config keys.
- Delete the dead `drone-gateway/src/which.ts` and `test/which.test.ts`. ADR 124
  removed their last consumer. AGENTS.md says to remove dead code.
- The "structurally visible failure" ask stays out of scope. In this repo the
  failure is already loud: the gateway logs at `error`, an `active` room posts
  the error, and `run-agent` writes stderr and exits 1. The silent swallow is in
  the external `swarm-tools` project. Record that as a separate follow-up note.
- The monorepo-wide check is a validation step, not a code change. `drone-swarm`,
  `drone-swarm-project`, `mcp-swarm`, and `drone-coordinator` start no local
  binary. `drone-swarm-common/src/spawner.ts` spawns a path that its only
  caller, the beacon, already resolved. Record these as clean.
- No changeset. This repo never had a changeset `.md` file. It uses hand-written
  CHANGELOG files. BUG-001 and BUG-002 shipped without one.
- New record: ADR 307. Update `docs/agents/executable-resolution-refactor.md`.
- **Correction to the report.** The report lists `drone-swarm-common` as the home
  of `resolveDroneExecutable` and `commandExistsOnPath`. These helpers live in
  `drone-core`.

## Steps

Every step is done by the `code` agent, except Step 9, which the `review` agent
does. Steps 1–2 change one file and must be done in order.

### Step 1 — Add the shared helpers to `drone-core/src/utils.ts`

Add the import for `os` and `dirname`:

```ts
import { access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { sep, join, dirname } from 'node:path';
import { homedir as osHomedir } from 'node:os';
```

Add two private helpers above `commandExistsOnPath`:

```ts
function executableExtensions(env: NodeJS.ProcessEnv): string[] {
  return process.platform === 'win32'
    ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .map(ext => ext.toLowerCase())
    : [''];
}

async function resolveInDirectory(
  command: string,
  directory: string,
  extensions: string[]
): Promise<string | null> {
  for (const ext of extensions) {
    const candidate = join(directory, command + ext);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Not in this directory; try the next extension or directory.
    }
  }
  return null;
}
```

Refactor the body of `commandExistsOnPath` to use them. The public result does
not change:

```ts
export async function commandExistsOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  if (!command) {
    return false;
  }
  if (command.includes(sep) || command.includes('/')) {
    try {
      await access(command, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  const pathSep = process.platform === 'win32' ? ';' : ':';
  const extensions = executableExtensions(env);
  const directories = (env.PATH ?? '').split(pathSep).filter(Boolean);
  for (const directory of directories) {
    if (await resolveInDirectory(command, directory, extensions)) {
      return true;
    }
  }
  return false;
}
```

Add `defaultStandardDirs` below `commandExistsOnPath`:

```ts
export interface DefaultStandardDirsOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  execPath?: string;
  homedir?: string;
}

/**
 * The standard install directories to probe when a bare command name is not on
 * PATH. A systemd user unit or a cron job starts with a small PATH. The list is
 * computed in the current process, so it does not depend on PATH.
 */
export function defaultStandardDirs(
  options: DefaultStandardDirsOptions = {}
): string[] {
  const {
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    homedir = osHomedir(),
  } = options;

  const dirs: string[] = [dirname(execPath), join(homedir, '.local', 'bin')];

  const pnpmHome =
    env.PNPM_HOME && env.PNPM_HOME.trim() !== ''
      ? env.PNPM_HOME
      : platform === 'win32'
        ? join(env.LOCALAPPDATA ?? join(homedir, 'AppData', 'Local'), 'pnpm')
        : platform === 'darwin'
          ? join(homedir, 'Library', 'pnpm')
          : join(homedir, '.local', 'share', 'pnpm');
  dirs.push(join(pnpmHome, 'bin'));

  if (platform === 'win32') {
    dirs.push(join(env.APPDATA ?? join(homedir, 'AppData', 'Roaming'), 'npm'));
  } else {
    dirs.push('/usr/local/bin');
    if (platform === 'darwin') {
      dirs.push('/opt/homebrew/bin');
    }
  }

  return dirs;
}
```

### Step 2 — Rewrite `resolveDroneExecutable` in `drone-core/src/utils.ts`

Replace the options interface and the function:

```ts
export interface ResolveDroneExecutableOptions {
  commandName?: string;
  env?: NodeJS.ProcessEnv;
  fallbackArgv1?: string;
  /**
   * Override the standard install directories probed when PATH lookup fails.
   * Defaults to defaultStandardDirs({ env }). This is the test seam.
   */
  standardDirs?: string[];
}

function resolutionErrorMessage(
  commandName: string,
  fallbackArgv1: string | undefined,
  env: NodeJS.ProcessEnv
): string {
  const pathInEffect =
    env.PATH && env.PATH.trim() !== '' ? env.PATH : '(empty)';
  const fallback = fallbackArgv1 ? ` or fallback path "${fallbackArgv1}"` : '';
  return (
    `Unable to resolve executable "${commandName}" from PATH (${pathInEffect})` +
    `${fallback}, or the standard install directories. ` +
    `If it is installed, set its absolute path (gateway config "agentPath", ` +
    `beacon "--spawn-agent-path").`
  );
}

export async function resolveDroneExecutable(
  options: ResolveDroneExecutableOptions = {}
): Promise<string> {
  const {
    commandName = 'drone-agent',
    env = process.env,
    fallbackArgv1,
    standardDirs,
  } = options;

  if (await commandExistsOnPath(commandName, env)) {
    return commandName;
  }

  const isBareName = !commandName.includes(sep) && !commandName.includes('/');
  if (isBareName) {
    const extensions = executableExtensions(env);
    const dirs = standardDirs ?? defaultStandardDirs({ env });
    for (const directory of dirs) {
      const resolved = await resolveInDirectory(
        commandName,
        directory,
        extensions
      );
      if (resolved) {
        return resolved;
      }
    }
  }

  if (fallbackArgv1 && (await commandExistsOnPath(fallbackArgv1, env))) {
    return fallbackArgv1;
  }

  throw new Error(resolutionErrorMessage(commandName, fallbackArgv1, env));
}
```

### Step 3 — Export from `drone-core/src/index.ts`

In the `from './utils.js'` export block (near line 192), add the new names:

```ts
export {
  commandExistsOnPath,
  resolveDroneExecutable,
  defaultStandardDirs,
  type ResolveDroneExecutableOptions,
  type DefaultStandardDirsOptions,
} from './utils.js';
```

### Step 4 — Build `drone-core`

Run `pnpm --filter drone-core run build`. Dependent packages read
`drone-core/dist`. Do this before any typecheck or LSP check in a dependent
package.

### Step 5 — Delete the dead gateway `which` helper

1. Confirm it is dead: `grep -rn "which" drone-gateway/src drone-gateway/test`.
   Only `drone-gateway/src/which.ts` and `drone-gateway/test/which.test.ts` must
   define or import the `which()` function. No other file may import it.
2. Delete `drone-gateway/src/which.ts`.
3. Delete `drone-gateway/test/which.test.ts`.
4. Check `drone-gateway/CONTEXT.md` and `drone-gateway/README.md` for a `which`
   reference. Correct it if one exists. Do not edit old ADRs.

### Step 6 — Add tests in `drone-core/test/index.test.ts`

Import `defaultStandardDirs` with the other helpers. Add these tests:

1. Linux order. Call
   `defaultStandardDirs({ platform: 'linux', homedir: '/home/x', execPath: '/opt/node/bin/node', env: {} })`.
   Assert the exact array:
   `['/opt/node/bin', '/home/x/.local/bin', '/home/x/.local/share/pnpm/bin', '/usr/local/bin']`.
2. `PNPM_HOME` wins. Call with `env: { PNPM_HOME: '/custom/pnpm' }` on Linux.
   Assert the array contains `/custom/pnpm/bin` and not the default.
3. macOS. Call with `platform: 'darwin'`. Assert the array contains
   `~/.local/bin`, `~/Library/pnpm/bin`, `/usr/local/bin`, `/opt/homebrew/bin`.
4. Windows. Call with `platform: 'win32'`, `env: { APPDATA: 'C:\\Users\\x\\AppData\\Roaming', LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local' }`.
   Assert the array contains the npm dir and the pnpm bin dir.
5. Fallback works. Make a temporary directory. Write an executable file named
   `drone-agent-fake` in it (`chmod 0o755`). Call
   `resolveDroneExecutable({ commandName: 'drone-agent-fake', env: { PATH: '/nonexistent' }, standardDirs: [tmpDir] })`.
   Assert it returns the full path in `tmpDir`.
6. Message names the PATH and the config keys. Call
   `resolveDroneExecutable({ commandName: 'no-such-binary-xyz', env: { PATH: '/usr/bin:/bin' }, standardDirs: [] })`.
   Assert the error message contains `/usr/bin:/bin`, `agentPath`, and
   `spawn-agent-path`.

Keep the four existing `resolveDroneExecutable` tests. They must still pass. Test
5 must fail if Steps 1–2 are reverted. Prove this by reverting the resolver
temporarily. Record the result.

### Step 7 — Write ADR 307 and add its index row

Create `docs/adr/307-executable-resolution-standard-dirs.md`. Use the ADR format.
Cover:

- **Context.** The G6 and G8 incidents. A bare name resolves against `PATH`. A
  systemd user unit and a cron job start with a small `PATH`. The G8 error
  reached the log, but the chat symptom was silence in a passive room.
- **D1.** The fallback lives in `resolveDroneExecutable`. One rule, one place.
- **D2.** The order is PATH, then standard directories, then `fallbackArgv1`.
- **D3.** The directory list is the pure `defaultStandardDirs`. It is computed in
  process. It does not shell out and does not read `PATH`.
- **D4.** The list is per platform: `dirname(execPath)`, `~/.local/bin`,
  `$PNPM_HOME/bin`, `/usr/local/bin`, plus `/opt/homebrew/bin` on macOS, plus
  `%APPDATA%\npm` on Windows.
- **D5.** All platforms are in scope. Tests inject `platform` and `env`.
- **D6.** The message names the `PATH` in effect and the config keys.
- **D7.** The dead `which.ts` is removed.
- **Out of scope.** The `swarm-notify` swallow lives in the external
  `swarm-tools` project.
- **Consequences.** The gateway, the beacon, and the subagent plugin inherit the
  fix. The `spawner.ts` in `drone-swarm-common` still trusts its caller.
- **Related.** ADR 124, ADR 044, ADR 305, ADR 306.

Add one row to `docs/adr/index.md` directly above the ADR 306 row. The index is
newest first.

### Step 8 — Update `docs/agents/executable-resolution-refactor.md`

Update the "Reasoning", "API", and "Status" sections. State the new resolution
order. State that `defaultStandardDirs` exists. State that gateway `which.ts` was
removed.

### Step 9 — Monorepo confirmed-clean audit (review agent)

Run these checks. Record the result in the plan memory.

```
grep -rn "resolveDroneExecutable(" --include=*.ts . | grep -v node_modules | grep -v /dist/
grep -rn -E "spawn\(|execFile\(|spawnSync\(" --include=*.ts . | grep -v node_modules | grep -v /dist/
```

Confirm these facts:

- `drone-swarm`, `drone-swarm-project`, `mcp-swarm`, and `drone-coordinator`
  start no local binary and resolve no binary. They are clean.
- `drone-swarm-common/src/spawner.ts` spawns `spawnerConfig.agentPath` with no
  resolution. Its only caller is the beacon, which resolves at startup. It is
  clean. Record it as a latent hazard for a future caller.
- No new bare-name spawn site exists.

### Step 10 — Check the work against the validation criteria

Run every item in the Validation Criteria section. Report each result.

## Dependencies and order

- Step 2 needs Step 1.
- Step 3 needs Steps 1 and 2.
- Step 4 needs Step 3.
- Step 5 is independent. Do it after Step 4.
- Step 6 needs Step 2. It uses Step 3 only for the import path.
- Steps 7 and 8 need the decisions only. Do them after Step 6.
- Step 9 needs Step 5.
- Step 10 is last.

## Validation criteria

1. LSP reports no errors, in every changed file and in every dependent package.
2. `pnpm run lint` passes with no errors.
3. `pnpm -r run build` passes with no errors.
4. `pnpm run test` passes. The new `drone-core` tests pass.
5. `tsc -p tsconfig.test.json` passes. This step type-checks the test files.
6. The regression test bites. Revert Steps 1–2. Test 5 in Step 6 must fail.
   Restore the change. The test must pass again.
7. The monorepo audit in Step 9 confirms the four packages are clean.
8. `grep -rn "which" drone-gateway/src` prints nothing. The dead code is gone.
9. The `drone-core` public exports include `defaultStandardDirs`.
10. ADR 307 exists and its index row is above the ADR 306 row.
11. `docs/agents/executable-resolution-refactor.md` states the new order.

## Follow-up (not in this plan)

Write a short project memory that records the `swarm-tools` half: `deliver()`
ignores the spawn result and always exits 0. That half is in the external
`~/drone-workspace/swarm-tools` project, not in this repo.

---

## EXECUTION SUMMARY (2026-12-09, branch rc/beta-1)

**Status: COMPLETE. All 10 steps done. All 11 validation criteria PASS.**

Commits: `6c4de411` (plan memory), `db27e353` (the fix), `05a9f6fa` (lint +
auto-insight). Plus ADR 307, doc update, and this memory summary.

### What was done

- **Step 1–2.** `drone-core/src/utils.ts`: added private `executableExtensions`
  and `resolveInDirectory`; refactored `commandExistsOnPath` to use them
  (public behaviour unchanged); added exported `defaultStandardDirs`; rewrote
  `resolveDroneExecutable` (PATH → standard dirs for a bare name →
  `fallbackArgv1` → throw) and added `resolutionErrorMessage`.
- **Step 3.** Exported `defaultStandardDirs` + `type DefaultStandardDirsOptions`
  from `drone-core/src/index.ts`.
- **Step 4.** Built `drone-core`.
- **Step 5.** Deleted `drone-gateway/src/which.ts` + `test/which.test.ts`
  (dead). No `which` reference in CONTEXT.md/README beyond the English word.
- **Step 6.** Added 6 tests to `drone-core/test/index.test.ts` (Linux order,
  PNPM_HOME wins, macOS, Windows, temp-dir fallback, error message).
- **Step 7.** Wrote `docs/adr/307-executable-resolution-standard-dirs.md`; index
  row inserted above the 306 row.
- **Step 8.** Rewrote `docs/agents/executable-resolution-refactor.md`
  (Reasoning/API/Status + a "Standard install directories" section).
- **Step 9.** Monorepo audit: `drone-swarm`, `drone-swarm-project`,
  `mcp-swarm`, `drone-coordinator` are CLEAN (no local binary spawn/resolve).
  `drone-swarm-common/src/spawner.ts:166` spawns `spawnerConfig.agentPath`
  unresolved; its only caller is the beacon, which resolves at
  `index.ts:409`. CLEAN, recorded as a LATENT HAZARD for a future caller.
- **Step 10.** Validation: LSP clean; `pnpm run lint` 0; `pnpm -r run build` 0;
  `pnpm run test` 5008 passed / 19 skipped / 0 failed; `tsc -p
  tsconfig.test.json` 0. Regression test PROVEN to bite (fails on revert of
  Steps 1–2, passes on restore).

### Plan gaps (2) — resolved by judgement

1. The plan's literal Windows test could not pass on a Linux host: the plan's
   `defaultStandardDirs` used host `join`, producing mixed-separator Windows
   paths. **Fix:** `defaultStandardDirs` now selects the path module by the
   injected `platform` (`win32` vs `posix`). The plan's directory order and
   contents are unchanged. This also better fulfils the plan's D3 ("all inputs
   injectable").
2. The plan's `rejects.toThrow(predicate)` for test 6 is unsupported by this
   vitest version (throws `TypeError: ... reading 'constructor'`). **Fix:**
   explicit `try/catch` + `expect(message).toContain(...)`.

### Report attribution correction

The report named `drone-swarm-common` as the home of `resolveDroneExecutable`
and `commandExistsOnPath`. They live in `drone-core/src/utils.ts`. The plan
recorded this; confirmed during execution.

### Follow-up (still not in this repo)

The `swarm-tools` half: `deliver()` ignores the spawn result and always exits 0.
External project `~/drone-workspace/swarm-tools`. Not written as a separate
memory here because that project is out of scope; noted in ADR 307 "Out of
scope" and in the project insights.
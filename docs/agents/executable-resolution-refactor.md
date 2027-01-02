# Executable Resolution Refactor

## Summary

Consolidated executable resolution across the monorepo into a single shared helper in `drone-core`, replacing ad-hoc `which`/PATH logic in `drone-gateway` and manual checks elsewhere. The resolver now also falls back to the standard install directories, so a bare command name resolves under a small `PATH` (a systemd user unit or a cron job).

## Changes

- Added `commandExistsOnPath(command, env)` and `resolveDroneExecutable(options)` to `drone-core/src/utils.ts`.
- Added `defaultStandardDirs(options)` to `drone-core/src/utils.ts`.
- Exported both helpers, `defaultStandardDirs`, and their options types from `drone-core/src/index.ts`.
- Added unit tests for the helpers in `drone-core/test/index.test.ts`.
- `drone-agent` subagent plugin now resolves `drone-agent` via `resolveDroneExecutable({ fallbackArgv1: process.argv[1] })`.
- `drone-agent` subagent test fixture uses the same helper to find the binary under test.
- `drone-beacon` startup resolves `config.spawnAgentPath` with `resolveDroneExecutable({ commandName: config.spawnAgentPath })` before passing the resolved path to the spawner.
- `drone-gateway` `LocalSpawnBackend` replaced its local `which.js`-based `resolveAgentPath` with `resolveDroneExecutable({ commandName: this.agentPath })`.
- `drone-gateway/test/local-spawn-backend.test.ts` was updated to mock `drone-core` instead of the removed local `which.js` path, and now asserts that the default `commandName: 'drone-agent'` is used when no `agentPath` is configured.
- Removed the dead `drone-gateway/src/which.ts` and its test `drone-gateway/test/which.test.ts`. ADR 124 removed their last consumer (see ADR 307).

## Rationale

Previously each package that spawned a `drone-agent` process invented its own resolution strategy:

- `drone-gateway` had a custom `which` implementation plus a hard-coded "starts with `/`" absolute-path check.
- `drone-beacon` relied on the caller to supply a valid path.
- `drone-agent` subagent logic had its own PATH-first + `argv[1]` fallback behavior.

The shared helper unifies these behaviors:

1. Accepts an absolute or relative path and validates executability.
2. Falls back to PATH lookup (with Windows `PATHEXT` support).
3. Falls back to the standard install directories (a bare name only).
4. Optionally falls back to `argv[1]` when the configured name is not found.
5. Throws a clear, consistent error message on failure.

This reduces duplication and makes spawn failures easier to diagnose across the swarm.

### Standard install directories

A bare command name resolves only against the invoking process's `PATH`. A systemd user unit and a cron job start with a small `PATH` that does not contain `~/.local/bin`, so a configured bare name such as `"agentPath": "drone-agent"` failed to resolve. The resolver now probes the standard install directories after a `PATH` miss.

The resolution order is: `PATH` lookup, then the standard install directories (bare name only), then `fallbackArgv1`, then throw.

The directory list is the pure, exported `defaultStandardDirs`. It is computed in the current process. It does not shell out and does not read `PATH`. All inputs (`env`, `platform`, `execPath`, `homedir`) are injectable for tests. The list is built with the platform's own path module, so a Windows path is built with Windows separators.

- All platforms: `dirname(process.execPath)`, then `~/.local/bin`.
- Linux: then `$PNPM_HOME/bin` (default `~/.local/share/pnpm/bin`), then `/usr/local/bin`.
- macOS: then `$PNPM_HOME/bin` (default `~/Library/pnpm/bin`), then `/usr/local/bin`, then `/opt/homebrew/bin`.
- Windows: then `($PNPM_HOME || %LOCALAPPDATA%\pnpm)\bin`, then `%APPDATA%\npm`.

The error message keeps the marker `Unable to resolve executable`. It names the `PATH` in effect and the absolute-path config keys (`agentPath`, `--spawn-agent-path`).

`commandExistsOnPath` keeps its behaviour. It is a pure `PATH` check.

## API

```ts
import {
  resolveDroneExecutable,
  commandExistsOnPath,
  defaultStandardDirs,
} from 'drone-core';

// Check only
const ok = await commandExistsOnPath('drone-agent');

// Resolve with optional argv[1] fallback (probes the standard dirs for a bare name)
const path = await resolveDroneExecutable({
  commandName: 'drone-agent',
  fallbackArgv1: process.argv[1],
});

// The standard install directories for a platform (pure; injectable inputs)
const dirs = defaultStandardDirs({ platform: 'linux', env: process.env });
```

## Related Commits

- `130baa9` — refactor(gateway): use shared `resolveDroneExecutable` from `drone-core`
- Earlier commits added the helper to `drone-core` and wired it into `drone-agent` and `drone-beacon`.

## Status

Completed, and extended by BUG-004 (ADR 307): the resolver falls back to the standard install directories, `defaultStandardDirs` exists, the error message names the `PATH` in effect and the config keys, and the dead `drone-gateway/src/which.ts` is removed.

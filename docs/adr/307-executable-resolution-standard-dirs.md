---
tags:
  [decision, drone-core, executable-resolution, path, systemd, cron, bug-fix]
related:
  [
    124-executable-resolution-refactor.md,
    044-gateway-core.md,
    305-gateway-dispatch-error-containment.md,
    306-gateway-inject-error-mapping.md,
  ]
---

# 307 — Bare-name executable resolution falls back to the standard install directories

**Status**: Implemented

## Context

A bare command name resolves only against the `PATH` of the invoking process. A
systemd user unit and a cron job start with a small `PATH` that does not contain
`~/.local/bin`. Two production incidents share this cause.

- **G8.** The gateway config had `"agentPath": "drone-agent"`. The spawn failed
  with `Unable to resolve executable "drone-agent" from PATH.` In a passive room,
  the operator saw silence: the error reached the log, but the chat symptom was
  no reply.
- **G6.** `swarm-notify` (external project `~/drone-workspace/swarm-tools`)
  spawned the bare name `drone-gateway-inject`. Delivery got `ENOENT` and the
  transport swallowed it. All notifications stopped without an error.

The defect was not fixed upstream. Only deployment-side workarounds existed.

## Decision

**D1 — The fallback lives in `resolveDroneExecutable`.** That function in
`drone-core/src/utils.ts` is the shared resolver. One rule, one place. Every
product call site inherits it: the `drone-agent` subagent plugin, the
`drone-beacon` startup, and the `drone-gateway` `LocalSpawnBackend` and
`spawnOnce`. `commandExistsOnPath` keeps its behaviour — it is a pure `PATH`
check, used by the LSP plugin and the lightpanda plugin.

**D2 — The order is `PATH`, then the standard directories, then `fallbackArgv1`.**
The standard directories are probed only for a bare name (no separator). A
path-like name is not probed.

**D3 — The directory list is the pure `defaultStandardDirs`.** It is computed in
the current process. It does not shell out and does not read `PATH`. All inputs
(`env`, `platform`, `execPath`, `homedir`) are injectable for tests.

**D4 — The list is per platform.** All platforms get `dirname(execPath)` then
`~/.local/bin`. Linux then adds `$PNPM_HOME/bin` (default
`~/.local/share/pnpm/bin`) and `/usr/local/bin`. macOS adds `$PNPM_HOME/bin`
(default `~/Library/pnpm/bin`), `/usr/local/bin`, and `/opt/homebrew/bin`.
Windows adds `($PNPM_HOME || %LOCALAPPDATA%\pnpm)\bin` then `%APPDATA%\npm`. The
list is built with the platform's own path module, so a Windows path is built
with Windows separators.

**D5 — All platforms are in scope now.** Unit tests inject `platform` and `env`.
Spawning on Windows and macOS stays untested, as it is today.

**D6 — The error message names the `PATH` in effect and the config keys.** The
message keeps the marker `Unable to resolve executable`. It names the `PATH` in
effect and names the absolute-path config keys (`agentPath`,
`--spawn-agent-path`). This turns a silent failure into a directing failure.

**D7 — The dead `which.ts` is removed.**
`drone-gateway/src/which.ts` and `drone-gateway/test/which.test.ts` are deleted.
ADR [124](124-executable-resolution-refactor.md) removed their last consumer.
`AGENTS.md` says to remove dead code.

## Consequences

- The gateway, the beacon, and the subagent plugin inherit the fix: a bare name
  resolves from a standard install directory when the process `PATH` misses it.
- The `spawner.ts` in `drone-swarm-common` still spawns a path that its caller
  resolved. It trusts its caller. It is a latent hazard for a future caller.
- The failure is already loud in this repo: the gateway logs at `error`, an
  `active` room posts the error, and `run-agent` writes stderr and exits 1. The
  silent swallow is in the external `swarm-tools` project. That half stays out
  of scope and is recorded as a separate follow-up.
- A regression test writes a fake executable into a temporary directory and
  resolves it through an injected `standardDirs`. It fails when the resolver
  change is reverted.

## Out of scope

The `swarm-notify` swallow lives in the external `swarm-tools` project.
`deliver()` ignores the spawn result and always exits 0. That project is not in
this repo.

## Related

- [124-executable-resolution-refactor](124-executable-resolution-refactor.md) —
  the refactor that introduced `resolveDroneExecutable` and removed the
  gateway `which` consumer; this ADR extends the resolver it left in place
- [044-gateway-core](044-gateway-core.md) — the gateway core whose spawn backend
  inherits the fix
- [305-gateway-dispatch-error-containment](305-gateway-dispatch-error-containment.md)
  — the containment half of a sibling incident family
- [306-gateway-inject-error-mapping](306-gateway-inject-error-mapping.md) — the
  reporting half of that family

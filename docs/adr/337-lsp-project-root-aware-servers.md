---
tags:
  [
    decision,
    lsp,
    project-root,
    workspace,
    lifecycle,
    drone-core,
    drone-agent,
    adr,
  ]
related:
  [
    decisions/199-lsp-lifecycle-management.md,
    decisions/102-multi-language-lsp-support.md,
    decisions/162-home-dir-project-config-dedupe.md,
    decisions/114-lsp-eacces-scan-and-onbeforeprompt.md,
  ]
---

# 337 — LSP servers start at the correct project root

**Status**: Implemented

## Context

One `ServerManager` served the whole session, created with
`workspaceRoot = process.cwd()` (`drone-agent/src/plugins/lsp/plugin.ts`).
Every server received `rootUri` and `workspaceFolders` set to the CWD
(`server/runtime-factory.ts`), eager detection scanned the CWD only
(`detectKnownLanguageSpecs`), `serverRuntimes` was keyed by `serverId`
alone, and `findRuntimeForFile` matched on file extension only.

When the agent touched a project that was **not** the CWD — a sibling or
unrelated directory — a project-oriented language server (TypeScript,
Python/pyright, Rust, Go, Lua, Svelte, PHP) started with the **wrong** root.
With no project model at that root the server produced wrong or empty
results, or errored. Ambient servers (shell, YAML, JSON, Dockerfile, TOML,
CSS, HTML) were unaffected: they are per-file and carry no project model.

The `KnownServerSpec.rootPatterns` field already classified the two kinds: a
non-empty pattern list means the server needs a project root; an empty list
means ambient.

## Decision

**D1 — Lazy root discovery.** Eager startup at the CWD is unchanged. Root
discovery happens on demand, when a file tool or LSP tool touches a file that
no running runtime serves. Only roots the agent actually touches are paid for.

**D2 — Nearest project marker.** For a file outside every running runtime's
root, the root is the nearest ancestor directory (file's own directory first,
stopping at the filesystem root) that contains one of the server's effective
`rootPatterns` (`config.rootPatterns ?? knownSpec.rootPatterns ?? []`). There
is no `$HOME` boundary, matching `resolveProjectConfig` (ADR
[162](162-home-dir-project-config-dedupe.md)).

**D3 — Containment matching.** A running runtime serves a file when the
extension matches **and** (the runtime is ambient **or** the file is under the
runtime's root). This keeps one server per workspace — including nested
packages — and is the pragmatic form of "nearest marker". A stricter
per-file nearest rule would compare
`resolveProjectRoot(dirname(file), patterns) === runtime.root` instead.

**D4 — No marker means no server.** A project-oriented file with no marker
above it starts no server. `startServerForFile` returns `false`,
`requireRuntimeForFile` throws
`No LSP project root found for <file> (looked for: <patterns>).`, and the
manager logs a warning. Nothing is recorded in the server-state map (there is
no instance to record).

**D5 — Runtime key.** A runtime's key is `serverId` when its root is the
workspace root, and `${serverId}@${root}` otherwise. Ambient servers always
use the bare `serverId`. The start dedup and the crash guard key on the
runtime key, not the server id, so a crash in one project does not block
another.

**D6 — Ambient servers unchanged.** An ambient server keeps the bare
`serverId` key, `root = workspaceRoot`, and `projectOriented = false`, and
matches any file by extension.

**D7 — No relative-path change.** `resolveTargetFilePath` and
`parsePositionInput` still resolve relative tool paths against the CWD (the
Workspace contract); absolute paths pass through.

## Implementation

- `drone-core/src/lsp-types.ts` — `DroneLspServerState` gains `root?: string`.
- `drone-agent/src/plugins/lsp/server/helpers.ts` — new `resolveProjectRoot`
  and `isUnder`.
- `drone-agent/src/plugins/lsp/server/types.ts` — `ServerRuntime` gains
  `serverId`, `root`, `projectOriented`.
- `drone-agent/src/plugins/lsp/server/runtime-factory.ts` — the initialize
  handshake and the spawn `cwd` use `runtime.root`; the factory takes the
  runtime id, server id, root, and orientation.
- `drone-agent/src/plugins/lsp/server/documents.ts` — document sync walks
  `runtime.root`, not the CWD root.
- `drone-agent/src/plugins/lsp/server.ts` — `runtimeKey`, keyed dedup and
  crash guard, root-aware `findRuntimeForFile`, `resolveRootForFile` +
  the D4 refusal, the eager gate (a configured project-oriented server starts
  eagerly only when the workspace root carries its marker), de-duplication of
  `getAvailableServers`/`preinstallKnownServers`, absolute-path rendering for
  out-of-workspace diagnostics, and `workspaceRoot` exposed on the manager.
- `drone-agent/src/plugins/lsp/plugin.ts` — the `lsp-status` fragment shows
  the root for a non-workspace runtime.

## Consequences

- A project-oriented server starts with the correct project root, so its
  project model (tsconfig/`node_modules`, `pyproject`/site-packages) is
  correct. Two projects yield two isolated runtimes.
- A marker-less project gets a clear failure instead of a wrong-rooted server.
- Eager startup is now gated: a configured project-oriented server comes up
  eagerly only when the workspace root carries its marker. The known-spec
  eager path was already gated this way; the configured path was not, and a
  configured server would otherwise come up rootless at a marker-less CWD.
- The lazy path costs one discovery walk (marker probes up the tree) on the
  first touch of a file outside the workspace.

## Related

- [199-lsp-lifecycle-management](199-lsp-lifecycle-management.md) — the lazy
  start policy and the `requireRuntimeForFile` chokepoint this extends
- [102-multi-language-lsp-support](102-multi-language-lsp-support.md) — the
  known-spec table and on-demand startup
- [162-home-dir-project-config-dedupe](162-home-dir-project-config-dedupe.md) —
  the project-config walk this mirrors
- [114-lsp-eacces-scan-and-onbeforeprompt](114-lsp-eacces-scan-and-onbeforeprompt.md) —
  workspace-scan hardening

---
key: plan-lsp-project-root-aware-servers
tags:
  - plan
  - lsp
  - drone-agent
created: 2026-12-29T04:30:50.340Z
updated: 2026-12-29T04:55:11.459Z
---

# Plan — LSP project-root-aware servers (start project-oriented servers at the correct root)

Status: ready to execute. Written 2026-12-28. Approach: B-lazy with A fallback.

## What and why

Today one `ServerManager` serves the whole session, created with `workspaceRoot = process.cwd()`
(`drone-agent/src/plugins/lsp/plugin.ts`). Every server gets `rootUri`/`workspaceFolders` = CWD
(`server/runtime-factory.ts`), eager detection scans CWD only (`detectKnownLanguageSpecs`), and
`serverRuntimes` is keyed by `serverId` alone with `findRuntimeForFile` matching by extension only.

When the agent touches a project that is NOT the CWD (a sibling or unrelated directory),
project-oriented servers (typescript-language-server, pyright, rust-analyzer, gopls, lua, svelte,
intelephense) start with the WRONG root. They then have no project model, so results are wrong or
the server errors. Ambient servers (bash, yaml, json, dockerfile, toml, css, html) do not care,
because they are per-file.

This plan makes a project-oriented server start with the correct project root, discovered on demand
from the file that needs it. A file with no discoverable root gets a clear failure instead of a
wrong-rooted server.

## Terms

- **Project-oriented server**: a server whose effective `rootPatterns` is not empty. Rooted at a
  project marker. Specs: typescript, pyright, rust-analyzer, gopls, lua-language-server,
  svelte-language-server, intelephense.
- **Ambient server**: a server whose effective `rootPatterns` is empty. Per-file. No project model.
  Specs: bash-language-server, yaml-language-server, json-language-server,
  dockerfile-language-server, taplo, css-language-server, html-language-server.
- **Effective rootPatterns**: `config.rootPatterns ?? knownSpec?.rootPatterns ?? []`.
- **Project root** (of a file): the nearest ancestor directory of the file that contains one of the
  effective rootPatterns. The file's own directory is tested first. The walk stops at the
  filesystem root. No `$HOME` boundary (precedent: `resolveProjectConfig`, ADR 162).
- **Runtime key**: `serverId` when `root === workspaceRoot`; `serverId@<abs root>` otherwise.
  Ambient servers always use the bare `serverId` (their root is the workspace root).

## Locked decisions

- D1. Lazy root discovery. Eager startup at CWD is unchanged in behavior.
- D2. Nearest project marker always, for files outside every running runtime's root.
- D3. Matching rule: a running runtime serves a file when the extension matches AND (the runtime is
  ambient OR the file is under the runtime's root). This keeps one server for a whole workspace,
  including nested packages. It is the pragmatic form of "nearest marker". If strict per-file
  nearest is wanted later, change `findRuntimeForFile` to compare `resolveProjectRoot(dirname(file),
patterns) === runtime.root` instead of containment.
- D4. Fallback (call it "A"): a project-oriented file with no marker above it starts NO server.
  `startServerForFile` returns `false`, `requireRuntimeForFile` throws
  `No LSP project root found for <file> (looked for: <patterns>).` and the manager logs a warning.
  No state entry is created (there is no server instance).
- D5. `crashGuard` and `startDedup` are keyed by the runtime key, not by `serverId`. A crash in one
  project must not block another.
- D6. Ambient servers are unchanged: bare `serverId` key, `root = workspaceRoot`,
  `projectOriented = false`, extension-only match.
- D7. `resolveTargetFilePath` and `parsePositionInput` are unchanged. Relative tool paths still
  resolve against CWD (Workspace contract). Absolute paths pass through.
- D8. `onAfterToolCall` warm-up stays. It becomes root-aware automatically through the new
  `startServerForFile`.

## Files

Change list:

- `drone-core/src/lsp-types.ts` — add `root?: string` to `DroneLspServerState`.
- `drone-agent/src/plugins/lsp/server/helpers.ts` — add `resolveProjectRoot` and `isUnder`.
- `drone-agent/src/plugins/lsp/server/types.ts` — add `serverId`, `root`, `projectOriented` to
  `ServerRuntime`.
- `drone-agent/src/plugins/lsp/server/runtime-factory.ts` — root-driven `rootUri`,
  `workspaceFolders`, spawn `cwd`; set the new runtime fields; drop the `workspaceRoot` hook.
- `drone-agent/src/plugins/lsp/server/documents.ts` — sync documents under `runtime.root`.
- `drone-agent/src/plugins/lsp/server.ts` — runtime keying, root-aware lookups, root discovery and
  fallback, de-duplication in `getAvailableServers`/`preinstallKnownServers`, fragment root display.
- `drone-agent/src/plugins/lsp/plugin.ts` — render the root in the `lsp-status` fragment.
- `drone-agent/src/plugins/lsp/server/manager-types.ts` — expose `workspaceRoot` for rendering.
- Tests: new `drone-agent/test/lsp-project-root.test.ts`; extend `lsp-server-lifecycle.test.ts`,
  `lsp-plugin-warmup.test.ts`, `lsp-plugin.test.ts`.
- Docs: new `docs/adr/337-lsp-project-root-aware-servers.md`, update `docs/adr/index.md`,
  `drone-agent/README.md` LSP section, `docs/agents/` (small note).

---

## Steps

### Step 1 — drone-core: add `root` to the server state (agent: coder)

File: `drone-core/src/lsp-types.ts`.
Add the field to `DroneLspServerState`:

```ts
/** Absolute project root this server instance serves. Absent on legacy rows. */
root?: string;
```

The state is not schema-validated, so no schema change is needed.
Run `pnpm -r run build` after this step (dependents resolve `drone-core` from `dist/`).

### Step 2 — helpers: root discovery and containment (agent: coder)

File: `drone-agent/src/plugins/lsp/server/helpers.ts`. Reuse the existing `workspaceHasMarkers`.

```ts
/** Nearest ancestor dir of startDir that holds a marker. startDir is tested first. */
export async function resolveProjectRoot(
  startDir: string,
  markers: string[]
): Promise<string | undefined> {
  if (markers.length === 0) return undefined;
  let dir = path.resolve(startDir);
  for (;;) {
    if (await workspaceHasMarkers(dir, markers)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return undefined;
    dir = parent;
  }
}

export function isUnder(childPath: string, rootPath: string): boolean {
  const rel = path.relative(rootPath, childPath);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
```

### Step 3 — runtime type: carry the root (agent: coder)

File: `drone-agent/src/plugins/lsp/server/types.ts`. Add to `ServerRuntime`:

```ts
serverId: string; // bare spec id, e.g. 'typescript'
root: string; // absolute project root this instance serves
projectOriented: boolean; // true when effective rootPatterns is not empty
```

### Step 4 — runtime factory: root-driven handshake and spawn (agent: coder)

File: `drone-agent/src/plugins/lsp/server/runtime-factory.ts`.

- Change the signature:
  `createRuntimeFromConfig(serverId, language, config, resolved, root, projectOriented, hooks)`.
- Set `serverId`, `root`, `projectOriented` on the returned runtime (both the tcp and stdio paths).
- `initializeClient(runtime, hooks)`: use `runtime.root` for `rootUri` and `workspaceFolders`
  (replace `hooks.workspaceRoot`).
- Spawn `cwd`: `resolved.cacheDir ?? root`.
- Remove `workspaceRoot` from `RuntimeFactoryHooks` (it is now per-runtime) and remove its
  assignment in `server.ts`.

### Step 5 — documents: sync under the runtime root (agent: coder)

File: `drone-agent/src/plugins/lsp/server/documents.ts`.

- `SyncRuntime` gains `root: string`.
- `syncServerDocuments(runtime, isConnected)` drops the `workspaceRoot` parameter and uses
  `runtime.root` in the `collectWorkspaceFiles` call.
- Update the call site in `server.ts`: `syncServerDocumentsImpl(runtime, () => ...)`.

### Step 6 — manager: keying, discovery, matching, fallback (agent: coder)

File: `drone-agent/src/plugins/lsp/server.ts`. This is the core change.

6a. Key helper:

```ts
function runtimeKey(serverId: string, root: string): string {
  return root === workspaceRoot ? serverId : `${serverId}@${root}`;
}
```

6b. `startCandidate(serverId, language, config, knownSpec, root)`. Compute
`projectOriented = (config.rootPatterns ?? knownSpec?.rootPatterns ?? []).length > 0`.
Compute `key = runtimeKey(serverId, root)`. Use `key` for `startDedup.run`, the live-runtime check,
`crashGuard.isBlocked`/`record`, `ensureServerState`, `serverRuntimes.set`, and the failure
`serverRuntimes.delete`. Pass `root` and `projectOriented` to `createRuntimeFromConfig`. Seed the
state with `root`.

6c. `findRuntimeForFile(filePath)`: add the containment test.

```ts
for (const runtime of serverRuntimes.values()) {
  if ((serverStates.get(runtime.id)?.status ?? 'connecting') !== 'connected')
    continue;
  if (!runtime.fileExtensions.includes(ext)) continue;
  if (runtime.projectOriented && !isUnder(filePath, runtime.root)) continue;
  return runtime;
}
```

6d. `startServerForFile(filePath)`: discover the root, then start or refuse.

```ts
const ext = path.extname(filePath).toLowerCase();
if (!ext) return false;

const configured = findConfiguredServerForExtension(ext);
if (configured) {
  const language = configured.config.language ?? configured.serverId;
  const spec = getKnownServerSpec(language);
  const patterns = configured.config.rootPatterns ?? spec?.rootPatterns ?? [];
  const root =
    patterns.length === 0
      ? workspaceRoot
      : await resolveProjectRoot(path.dirname(filePath), patterns);
  if (!root) {
    logger.warn(
      `lsp: no project root for ${filePath} (looked for ${patterns.join(', ')})`
    );
    return false;
  }
  return startCandidate(
    configured.serverId,
    language,
    configured.config,
    spec,
    root
  );
}

const spec = KNOWN_SERVER_SPECS.find(s =>
  s.fileExtensions.some(fe => fe.toLowerCase() === ext)
);
if (!spec) return false;
const root =
  spec.rootPatterns.length === 0
    ? workspaceRoot
    : await resolveProjectRoot(path.dirname(filePath), spec.rootPatterns);
if (!root) {
  logger.warn(
    `lsp: no project root for ${filePath} (looked for ${spec.rootPatterns.join(', ')})`
  );
  return false;
}
return startCandidate(
  spec.id,
  spec.language,
  knownSpecToConfig(spec),
  spec,
  root
);
```

6e. `requireRuntimeForFile(filePath)`: keep the demand-start, then change the throw to name the
missing root when no runtime can serve the file:
`No LSP project root found for ${filePath}.` (The current generic message stays for the
no-spec case.)

6f. Eager `initializeServers()`: the workspace-root server. Pass `root = workspaceRoot` and the
computed `projectOriented` to `createRuntimeFromConfig`. Keep the key `candidate.serverId` (bare,
because `root === workspaceRoot`). Seed state with `root: workspaceRoot`.

6g. De-duplication fixes (required once keys are compound):

- `getAvailableServers`: `const running = new Set([...serverRuntimes.values()].map(r => r.serverId));`
- `preinstallKnownServers`: `const skip = new Set([...serverRuntimes.values()].map(r => r.serverId), ...Object.keys(lspConfig.servers));`

6h. `renderDiagnosticsPrompt`: show a workspace-relative path when the file is under
`workspaceRoot`, otherwise the absolute path:

```ts
const relativePath = isUnder(diagnostic.filePath, workspaceRoot)
  ? path.relative(workspaceRoot, diagnostic.filePath) || diagnostic.filePath
  : diagnostic.filePath;
```

6i. Return `workspaceRoot` on the manager object (for the fragment): add `workspaceRoot` to
`ServerManager` in `manager-types.ts` and to the returned object.

### Step 7 — fragment: show the root (agent: coder)

File: `drone-agent/src/plugins/lsp/plugin.ts`.

```ts
const serverLines = states.map(s => {
  const suffix =
    s.root && s.root !== server.workspaceRoot ? ` (${s.root})` : '';
  return `${s.language}: ${s.status}${suffix}`;
});
```

Keep the rest of the fragment.

### Step 8 — tests (agent: tester)

- NEW `drone-agent/test/lsp-project-root.test.ts`: `resolveProjectRoot` and `isUnder`.
  Cases: marker in the start dir; marker in an ancestor dir; no marker (undefined); several
  patterns; walk stops at the filesystem root.
- `drone-agent/test/lsp-server-lifecycle.test.ts`: use the fake server
  (`lsp-fake-server.ts`) with a configured typescript server. Write a file in a tmp project that
  has `tsconfig.json`. Assert the runtime starts with `root` = that project and the initialize
  `rootUri` carries that path (extend `lsp-fake-server.ts` if it must echo the root). Assert a
  file with NO marker starts nothing and the demand-start error names the missing root. Assert two
  projects yield two isolated runtimes (two keys).
- `drone-agent/test/lsp-plugin-warmup.test.ts`: a file-op on an out-of-tree `.ts` file warms a
  root-corrected server (or refuses cleanly), not a CWD-rooted one.
- `drone-agent/test/lsp-plugin.test.ts`: the `lsp-status` fragment shows the root for a
  non-workspace state.
- Update existing tests that assert `states[0]?.id` for the workspace-root server (still the bare
  id) and any test that assumed extension-only matching for a project-oriented spec.

### Step 9 — docs and ADR (agent: coder)

- New `docs/adr/337-lsp-project-root-aware-servers.md`. Record: the single-CWD-root defect; D1
  lazy discovery; D2 nearest marker; D3 containment matching; D4 no-marker refusal; D5 per-key
  crash guard; D6 ambient unchanged. Related: ADR 199, 102, 162, 114.
- `docs/adr/index.md`: add the 337 row (fixed-width; pad to match the other rows).
- `drone-agent/README.md`: add a short paragraph to the LSP section: a project-oriented server
  starts at the nearest project marker above the file it serves; a file with no marker starts no
  server.
- `docs/agents/`: add one line to the LSP/testing note if a suitable page exists.

### Step 10 — check the work against the validation criteria (agent: reviewer)

Run every item in the Validation Criteria section. Re-read each changed file after linting
(prettier reflows files). Confirm each change is present (search the file for the new text and for
the removed text). Revert one test at a time to prove each new test discriminates.

---

## Dependencies and order

1. Step 1 first (drone-core type; then `pnpm -r run build`).
2. Steps 2 and 3 (helpers, types) before steps 4–6.
3. Step 4 and Step 5 before Step 6 (the factory and the sync must accept the root first).
4. Step 6 before Step 7.
5. Step 8 after Steps 1–7.
6. Step 9 after Step 8.
7. Step 10 last.
   Steps 1–3 are independent of each other and can run in parallel. Steps 4 and 5 are independent of
   each other. Steps 8 and 9 can run in parallel after Step 7.

## Validation criteria

- `pnpm -r run build` passes with zero errors (drone-core changed).
- `pnpm run typecheck` passes, including `tsc -p tsconfig.test.json`.
- `pnpm run lint` passes with zero errors (eslint and prettier).
- The fast suite `pnpm run test` passes.
- All LSP diagnostics are clean in the editor/LSP tools for every changed file.
- The new `lsp-project-root.test.ts` passes and covers: marker in dir, marker in ancestor, no
  marker, multiple patterns, stop at filesystem root.
- `lsp-server-lifecycle.test.ts` proves: (a) an out-of-tree file with a marker starts a server
  rooted at that marker; (b) an out-of-tree file with no marker starts nothing and the error names
  the missing root; (c) two projects produce two isolated runtimes; (d) an ambient server is
  unchanged.
- Reverting any one new behavior makes at least one new test fail (prove each test discriminates).
- Manual check: start a session in project A; ask for LSP work on a `.ts` file in project B (a
  sibling with its own `tsconfig.json`). One server serves each project; the `lsp-status` fragment
  shows both, with the B root named.
- `git diff --stat` shows no change to packages other than `drone-core` and `drone-agent` (plus
  docs).

---

## COMPLETION SUMMARY (executed 2026-12-28, commit `d3b85c29`, branch `rc/beta-1`)

All 10 steps executed. The plan was followed as written; one in-plan gap was closed (see below).

### What shipped

- `drone-core/src/lsp-types.ts` — `DroneLspServerState` gained `root?: string`.
- `server/helpers.ts` — new `resolveProjectRoot(startDir, markers)` (walk up, stop at fs root;
  empty markers → undefined) and `isUnder(child, root)` (path-boundary aware).
- `server/types.ts` — `ServerRuntime` gained `serverId`, `root`, `projectOriented`.
- `server/runtime-factory.ts` — signature is now
  `createRuntimeFromConfig(runtimeId, serverId, language, config, resolved, root, projectOriented, hooks)`.
  `initializeClient` uses `runtime.root` for `rootUri` + `workspaceFolders`; spawn `cwd = cacheDir ?? root`;
  `workspaceRoot` removed from `RuntimeFactoryHooks`; state seed carries `root`.
- `server/documents.ts` — `SyncRuntime` gained `root`; `syncServerDocuments(runtime, isConnected)`
  drops the `workspaceRoot` param and walks `runtime.root`.
- `server.ts` — `runtimeKey`; root-aware `findRuntimeForFile` (containment for project-oriented);
  `resolveRootForFile` + `attemptStartServerForFile` returning `{ started, missingRootPatterns? }`;
  D4 refusal in `requireRuntimeForFile` (`No LSP project root found for <file> (looked for: …).`);
  keyed `startDedup`/`crashGuard`; `getAvailableServers`/`preinstallKnownServers` dedupe by
  `runtime.serverId`; `renderDiagnosticsPrompt` absolute-path fallback for out-of-workspace files;
  `workspaceRoot` exposed on the manager object.
- `server/manager-types.ts` — `ServerManager` gained `workspaceRoot`.
- `plugin.ts` — new exported `formatServerStatusLine(state, workspaceRoot)` used by the `lsp-status`
  fragment to show the root of a non-workspace runtime.

### Gap closed (not in the original plan text)

The plan's eager-start step (6f) only said "pass root = workspaceRoot". But a *configured*
project-oriented server was being eager-started at a marker-less CWD, producing exactly the
wrong-rooted server the change exists to prevent — the two-project test surfaced this as a third,
rootless runtime. Fix: the eager path now skips a configured project-oriented server unless the
workspace root itself carries one of its markers (`workspaceHasMarkers(workspaceRoot, patterns)`),
matching the gate the known-spec eager path already had. Consequence recorded in ADR 337.

### Tests

- NEW `drone-agent/test/lsp-project-root.test.ts` (13 tests): `resolveProjectRoot` (dir, ancestor,
  none, multiple patterns, empty list), `isUnder` (self, descendant, sibling/parent, shared-string
  prefix), and four ServerManager integration cases (root at nearest marker with the recorded
  initialize `rootUri`/`workspaceFolders`; no-marker refusal; two isolated runtimes; ambient
  unchanged).
- `test/lsp-fake-server.{ts,mjs}` gained `recordInitialize` → appends `{ pid, params }` JSON lines
  to `initialize-params.jsonl` in the scenario dir (append, so multiple spawns in one scenario dir
  are all captured).
- `test/lsp-server-lifecycle.test.ts`: fixed the "eager-starts" fixture (marker now at the
  workspace root) and added "does not eager-start a configured project-oriented server when the
  workspace lacks its marker".
- `test/lsp-plugin.test.ts`: three `formatServerStatusLine` cases.
- `test/lsp-ergonomics.test.ts`: added `workspaceRoot: ''` to the `ServerManager` mock (the test
  type-check caught the missing required field).

### Validation (all green)

- `pnpm -r run build` clean; `pnpm run typecheck` clean (incl. `tsc -p tsconfig.test.json`).
- `pnpm run lint` clean; LSP diagnostics clean on every changed file.
- `pnpm run test`: **5546 passed / 19 skipped / 0 failed**. (An initial run failed one TUI test,
  `multiline-text-input.test.tsx` "renders cursor at end of a non-last line" — a pre-existing
  flake, untouched by this work; it passes in isolation and on the second full run.)
- Revert-and-prove (each discriminates): reverting the containment guard → "two isolated runtimes"
  fails; reverting the D4 throw → "refuses to start … when no marker exists" fails; reverting the
  eager gate → "does not eager-start … when the workspace lacks its marker" fails; reverting the
  handshake root to `process.cwd()` → "roots a project-oriented server at the nearest marker" fails.
  All four restored from `/tmp/lsp-revert-proof/` backups and re-verified.

### Files touched

19 files, +906/−97. Packages: `drone-core`, `drone-agent` (plus docs). No other package changed.
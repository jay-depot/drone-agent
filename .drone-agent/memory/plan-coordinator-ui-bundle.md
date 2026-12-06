---
key: plan-coordinator-ui-bundle
tags:
  - plan
  - beta
  - packaging
  - coordinator
  - ui
created: 2026-12-05T19:05:13.612Z
updated: 2026-12-06T01:07:02.167Z
---

# Plan: Bundle the Coordinator Web UI into the Coordinator Package

## Goal

Put the built web assets of `drone-coordinator-ui` into the `drone-coordinator` npm tarball. The UI package stays unpublished.

## Why

The coordinator serves a web UI. Today it reads the UI build output from a sibling path. A published coordinator package cannot find that path. The tarball then has no UI.

## Current behavior

`drone-coordinator/src/index.ts` has the function `resolveUiDistPath()` at line 326. It checks these paths in order:

1. `path.resolve(__dirname, '../../drone-coordinator-ui/dist')`
2. `path.resolve(__dirname, '../node_modules/drone-coordinator-ui/dist')`
3. `process.env.UI_DIST_PATH`
4. The first path again (fallback)

`__dirname` is the coordinator `dist` directory. No code imports the UI package at run time. The coordinator only serves the UI files. The Docker runtime stage copies a dangling symlink. It has no UI assets.

## Steps

### Step 1 — Add the in-tree path

Change `resolveUiDistPath()` in `drone-coordinator/src/index.ts`. Add a first check:

```ts
function resolveUiDistPath(): string {
  const bundledPath = path.join(__dirname, 'ui');
  if (existsSync(bundledPath)) {
    return bundledPath;
  }
  const monorepoPath = path.resolve(
    __dirname,
    '../../drone-coordinator-ui/dist'
  );
  // keep the existing branches below this point
}
```

### Step 2 — Add the copy step

Create `drone-coordinator/scripts/copy-ui.mjs`:

```js
import { cp, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../drone-coordinator-ui/dist');
const dest = path.resolve(here, '../dist/ui');

await access(src);
await cp(src, dest, { recursive: true });
```

Change the build script in `drone-coordinator/package.json`:

```json
"build": "tsc -b && node scripts/copy-ui.mjs"
```

### Step 3 — Remove the workspace dependency

Remove this line from `drone-coordinator/package.json`:

```json
"drone-coordinator-ui": "workspace:*",
```

### Step 4 — Add the files entry

Set the `files` field in `drone-coordinator/package.json`:

```json
"files": ["dist", "bin", "dist/ui"]
```

### Step 5 — Fix the Docker runtime stage

Open `docker/drone-coordinator.Dockerfile`. The runtime stage copies a dangling symlink. Change the runtime stage to copy the coordinator `dist` directory with the bundled `ui` directory. Do not copy the `drone-coordinator-ui` package.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. After a build, `drone-coordinator/dist/ui/index.html` exists.
6. `pnpm --filter drone-coordinator pack --dry-run` shows `dist/ui`.
7. Install the packed tarball. Start the coordinator. Open the web port. The UI loads.

## Order

- Step 1 to Step 4: no order constraint inside this group.
- Step 5 needs Step 2.
- The plan `plan-npm-publish-readiness` needs this plan complete.

## Risks

- The build order matters. The UI package must build before the coordinator copies its output. The root `pnpm -r build` is topological. Confirm this.
- The `dist/ui` copy must survive `tsc -b`. Confirm the copy runs after the TypeScript build.---
  key: plan-coordinator-ui-bundle
  tags:
  - plan
  - beta
  - packaging
  - coordinator
  - ui
    created: 2026-12-05T19:05:13.612Z
    updated: 2026-12-05T19:05:13.612Z

---

# Plan: Bundle the Coordinator Web UI into the Coordinator Package

## Goal

Put the built web assets of `drone-coordinator-ui` into the `drone-coordinator` npm tarball. The UI package stays unpublished.

## Why

The coordinator serves a web UI. Today it reads the UI build output from a sibling path. A published coordinator package cannot find that path. The tarball then has no UI.

## Current behavior

`drone-coordinator/src/index.ts` has the function `resolveUiDistPath()` at line 326. It checks these paths in order:

1. `path.resolve(__dirname, '../../drone-coordinator-ui/dist')`
2. `path.resolve(__dirname, '../node_modules/drone-coordinator-ui/dist')`
3. `process.env.UI_DIST_PATH`
4. The first path again (fallback)

`__dirname` is the coordinator `dist` directory. No code imports the UI package at run time. The coordinator only serves the UI files. The Docker runtime stage copies a dangling symlink. It has no UI assets.

## Steps

### Step 1 — Add the in-tree path

Change `resolveUiDistPath()` in `drone-coordinator/src/index.ts`. Add a first check:

```ts
function resolveUiDistPath(): string {
  const bundledPath = path.join(__dirname, 'ui');
  if (existsSync(bundledPath)) {
    return bundledPath;
  }
  const monorepoPath = path.resolve(
    __dirname,
    '../../drone-coordinator-ui/dist'
  );
  // keep the existing branches below this point
}
```

### Step 2 — Add the copy step

Create `drone-coordinator/scripts/copy-ui.mjs`:

```js
import { cp, access } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../../drone-coordinator-ui/dist');
const dest = path.resolve(here, '../dist/ui');

await access(src);
await cp(src, dest, { recursive: true });
```

Change the build script in `drone-coordinator/package.json`:

```json
"build": "tsc -b && node scripts/copy-ui.mjs"
```

### Step 3 — Remove the workspace dependency

Remove this line from `drone-coordinator/package.json`:

```json
"drone-coordinator-ui": "workspace:*",
```

### Step 4 — Add the files entry

Set the `files` field in `drone-coordinator/package.json`:

```json
"files": ["dist", "bin", "dist/ui"]
```

### Step 5 — Fix the Docker runtime stage

Open `docker/drone-coordinator.Dockerfile`. The runtime stage copies a dangling symlink. Change the runtime stage to copy the coordinator `dist` directory with the bundled `ui` directory. Do not copy the `drone-coordinator-ui` package.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. After a build, `drone-coordinator/dist/ui/index.html` exists.
6. `pnpm --filter drone-coordinator pack --dry-run` shows `dist/ui`.
7. Install the packed tarball. Start the coordinator. Open the web port. The UI loads.

## Order

- Step 1 to Step 4: no order constraint inside this group.
- Step 5 needs Step 2.
- The plan `plan-npm-publish-readiness` needs this plan complete.

## Risks

- The build order matters. The UI package must build before the coordinator copies its output. The root `pnpm -r build` is topological. Confirm this.
- The `dist/ui` copy must survive `tsc -b`. Confirm the copy runs after the TypeScript build.

---

## Execution summary — completed 2026-12-05 (branch `feat/coordinator-ui-bundle`, commit `456d8987`)

All steps done. All 7 validation criteria pass.

- Step 1: `resolveUiDistPath()` now checks `path.join(__dirname, 'ui')` first.
- Step 2: added `drone-coordinator/scripts/copy-ui.mjs`; build script is `tsc -b && node scripts/copy-ui.mjs`.
- Step 3: removed the `drone-coordinator-ui` workspace dependency; `pnpm-lock.yaml` synced.
- Step 4: `files: ["dist", "bin", "dist/ui"]`.
- Step 5: Docker runtime stage drops the dangling `drone-coordinator-ui` workspace symlink.

### Deviations and findings

- Step 5 premise was imprecise. No branch or commit ever copied `/app/drone-coordinator-ui`
  in the runtime stage (recovered from git history). The real defect is a dangling workspace
  symlink (`drone-coordinator/node_modules/drone-coordinator-ui`) carried by the wholesale
  coordinator copy from the builder's `pnpm install`. The bundled UI already travels inside
  `drone-coordinator/dist/ui`. Fix: a `RUN rm -rf` for that symlink. Verified by building the
  image and fetching the UI over the web port.
- Plan Risk 1 (build order) confirmed. After the dependency edge is removed, the UI still
  builds before the coordinator (both descend from drone-swarm-common). Verified over repeated
  clean builds and at high `--workspace-concurrency`.
- Plan Risk 2 (`dist/ui` survives `tsc -b`) confirmed. The copy script runs after `tsc -b` in
  the same build script.
- Build gotcha found: `rm -rf drone-coordinator/dist` without also removing the gitignored
  `tsconfig.tsbuildinfo` makes `tsc -b` emit nothing, so only `copy-ui.mjs` runs and `dist`
  has `ui/` but no `index.js`. Docker has no `.dockerignore`, so a dirty local `dist` leaks
  into the image and crashes at startup. Clean both.

### Validation evidence

1. LSP: clean.
2. `pnpm run lint`: pass.
3. `pnpm -r run build`: pass.
4. `pnpm run test`: 4896 passed, 19 skipped.
5. `drone-coordinator/dist/ui/index.html` exists after build.
6. `pnpm --filter drone-coordinator pack --dry-run`: `dist/ui` (8 files incl. `index.html`) and `bin` present; no `src`/`test`.
7. Installed the packed tarball, started the coordinator, fetched the UI over HTTP (200).

`plan-npm-publish-readiness` precondition is now satisfied.

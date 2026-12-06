---
tags: [decision, adr, coordinator, packaging, ui, npm, docker]
related:
  [
    021-coordinator-web-ui.md,
    025-coordinator-web-ui-http-port.md,
    042-coordinator-server-refactor.md,
    154-bin-shims-replace-entry-gates.md,
  ]
---

# 291 — Bundle the coordinator web UI into the coordinator package

**Summary**: The coordinator serves a web UI, but it read the UI build output
from a sibling monorepo path (`../../drone-coordinator-ui/dist`). A published
`drone-coordinator` npm tarball has no sibling, so the tarball shipped no UI and
the served page was missing. This ADR copies the built `drone-coordinator-ui`
assets into `drone-coordinator/dist/ui` at build time, makes `resolveUiDistPath()`
prefer that in-tree directory, drops the `drone-coordinator-ui` workspace
dependency, adds a `files` allowlist, and removes the dangling workspace symlink
from the Docker runtime stage. The `drone-coordinator-ui` package stays
unpublished; only its build output ships.

**Status**: Implemented (branch `feat/coordinator-ui-bundle`, PR #169, 2026-12-05)

## Context

The coordinator serves the React dashboard (ADR [021](021-coordinator-web-ui.md))
on its web port (ADR [025](025-coordinator-web-ui-http-port.md)). At startup
`resolveUiDistPath()` resolved the UI build directory by checking, in order:

1. `path.resolve(__dirname, '../../drone-coordinator-ui/dist')`
2. `path.resolve(__dirname, '../node_modules/drone-coordinator-ui/dist')`
3. `process.env.UI_DIST_PATH`
4. the first path again (fallback)

`__dirname` is the coordinator `dist` directory. The first path is a sibling of
the coordinator package inside the monorepo. No code imports the
`drone-coordinator-ui` package at run time; the coordinator only serves the
files. The package is `private: true` and is never published.

Two consequences:

- A published `drone-coordinator` package has no `../../drone-coordinator-ui`
  sibling, so the first path does not exist. The tarball contains no UI assets.
- The Docker runtime stage copied the coordinator package wholesale, which
  carried the pnpm workspace symlink `drone-coordinator/node_modules/drone-coordinator-ui`
  into the image. The link points at the UI package, which is not copied into the
  runtime stage, so it dangles.

This blocks the first beta publish (`plan-npm-publish-readiness`), which must not
publish `drone-coordinator-ui` but must ship the coordinator with a working UI.

## Decision

### D1 — Prefer an in-tree `dist/ui`

`resolveUiDistPath()` gains a first check for `path.join(__dirname, 'ui')`. When
that directory exists, the coordinator returns it. The monorepo sibling path, the
`node_modules` path, and `UI_DIST_PATH` are kept as fallbacks, so a monorepo
checkout that has not run the copy step still works.

### D2 — Copy the UI build output at build time

A new `drone-coordinator/scripts/copy-ui.mjs` copies
`../../drone-coordinator-ui/dist` to `../dist/ui` (`cp` recursive). The
coordinator `build` script becomes `tsc -b && node scripts/copy-ui.mjs`, so the
copy runs after the TypeScript build and the assets land inside the coordinator's
own `dist`.

### D3 — Drop the `drone-coordinator-ui` workspace dependency

Nothing imports the UI package at run time. The dependency only made the
coordinator tarball depend on an unpublished package. It is removed from
`drone-coordinator/package.json` (and the lockfile). The UI package is still a
workspace member and still builds; it is simply not a dependency of the
coordinator.

### D4 — Add a `files` allowlist

`drone-coordinator/package.json` gains `"files": ["dist", "bin", "dist/ui"]`, so
the packed tarball contains the compiled `dist`, the `bin` shim, and the bundled
UI. Without an allowlist npm packs `src`, `test`, and build files.

### D5 — Remove the dangling workspace symlink in the Docker runtime stage

The runtime stage's wholesale `COPY --from=builder /app/drone-coordinator`
carries the pnpm workspace symlink to the unpublished UI package. The UI now
travels inside `drone-coordinator/dist/ui`, so the symlink is dead weight and a
reference to a package that is not in the image. A `RUN rm -rf` removes
`/app/drone-coordinator/node_modules/drone-coordinator-ui` and
`/app/node_modules/.pnpm/node_modules/drone-coordinator-ui`.

## Consequences

- The `drone-coordinator` tarball contains `dist/ui/index.html` and its assets,
  so a published coordinator serves its UI with no sibling package.
- The UI package stays unpublished; only its build output ships.
- The coordinator build depends on the UI build having run first. The root
  `pnpm -r build` is topological and both packages descend from
  `drone-swarm-common`, so the UI still builds before the coordinator even
  without the direct dependency edge. Verified over repeated clean builds and at
  high `--workspace-concurrency`.
- The `dist/ui` copy survives `tsc -b` because the copy runs after it in the same
  build script.
- **Gotcha.** `rm -rf drone-coordinator/dist` without also removing the
  gitignored `tsconfig.tsbuildinfo` makes `tsc -b` a no-op, so only the copy
  script runs and `dist` has `ui/` but no `index.js`. The Docker build has no
  `.dockerignore`, so a dirty local `dist` leaks into the image and the
  container dies with `ERR_MODULE_NOT_FOUND`. Clean both when forcing a rebuild.

## Related

- [021-coordinator-web-ui](021-coordinator-web-ui.md) — the coordinator dashboard this packages
- [025-coordinator-web-ui-http-port](025-coordinator-web-ui-http-port.md) — the web port that serves it
- [042-coordinator-server-refactor](042-coordinator-server-refactor.md) — `buildApp()` and the config-dir layout
- [154-bin-shims-replace-entry-gates](154-bin-shims-replace-entry-gates.md) — the bin shim the runtime stage invokes

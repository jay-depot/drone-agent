---
tags:
  [decision, adr, testing, vitest, monorepo, drone-swarm-common, knowledge-base]
related:
  [
    189-coordinator-wiki-tag-scaleup.md,
    042-coordinator-server-refactor.md,
    027-drone-swarm-common.md,
  ]
---

# 285 — Unified vitest workspace aliases across package-local test runs

**Summary**: Test runs created `drone-beacon/knowledge-base/` and
`drone-coordinator/knowledge-base/`. The cause was two module instances of
`drone-swarm-common/src/wiki-storage.ts` in one process. The wiki routes read
the knowledge-base directory through a **bare** import
(`import('drone-swarm-common')`). The wiki tests set it through a **relative**
source import (`../../drone-swarm-common/src/index.js`). The root
`vitest.config.ts` aliased the bare name to source, so both specifiers resolved
to one module and the tests passed. A package-local run had no config, so
vitest applied its defaults, which carry no aliases: the relative import loaded
`drone-swarm-common/src/`, the bare import loaded
`node_modules/drone-swarm-common/dist/`, and these are two module instances. The
test called `setKnowledgeBaseDir()` on the first instance; the route read the
default `./knowledge-base` from the second, relative to the package directory.

**Status**: Implemented (2026-11-29, branch `feat/swarm-shared-macros`)

## Context

`drone-swarm-common/src/wiki-storage.ts` kept the knowledge-base directory in
module-global state (`let kbDir = './knowledge-base'`). The wiki routes read this
value through a bare `drone-swarm-common` import. The wiki tests set it through a
relative source import. The root config resolved both specifiers to one module,
so the set call reached the route.

No package had its own vitest config. When vitest started in a package
directory, it applied its own defaults, which do not carry the root aliases.
The relative import then loaded source while the bare import loaded the built
`dist/` copy — two module instances with independent state.

Evidence:

- `pnpm --filter drone-beacon test` → 22 failures, and it wrote
  `drone-beacon/knowledge-base/`.
- `pnpm --filter drone-coordinator test` → 1 failure, and it wrote
  `drone-coordinator/knowledge-base/`.
- Root `pnpm test` → 4843 pass, no pollution.
- Probe: `setKnowledgeBaseDir === setKnowledgeBaseDir` was `false` from a
  package directory and `true` from the root.

The defect was old and recurring. Commit `29e8b80b` removed the polluted
directories (a symptom fix). Three project insights (2026-08-21, 2026-09-26,
2026-09-27) described the same cause.

A second, latent defect surfaced during the fix: the root config's **subpath**
aliases (`drone-swarm-common/wiki-storage`, `/spawner`, `/tls`) never worked.
Vitest matches an alias by prefix and uses the **first** match. The base
`drone-swarm-common` entry came first, so it swallowed every subpath. This is
ADR [189](189-coordinator-wiki-tag-scaleup.md).

## Decision

- **D1 — One shared alias map.** The workspace alias map lives in one new
  module at the repository root, `vitest.shared.ts`. It exports
  `workspaceAliases` and a `createNodeTestConfig(options)` helper. Every package
  with a `test/` directory gets its own `vitest.config.ts` that uses this module.
  Nine packages get a new config: `drone-core`, `drone-common`,
  `drone-swarm-common`, `drone-beacon`, `drone-coordinator`, `drone-swarm`,
  `drone-agent`, `drone-gateway`, `mcp-swarm`.
- **D2 — Module-identity regression tests.** `drone-beacon/test/module-identity.test.ts`
  and `drone-coordinator/test/module-identity.test.ts` assert that the relative,
  bare, and subpath imports resolve to one module instance.
- **D3 — Process-wide store.** The knowledge-base directory is stored on
  `globalThis` under the registered key
  `Symbol.for('drone-swarm-common.knowledgeBaseDir')`. Two module instances in
  one process then share one value.
- **D4 — Ignore pollution.** `.gitignore` gains `knowledge-base/`. An in-repo
  `knowledge-base/` is always test pollution; production knowledge bases live
  under `~/.drone-beacon/` and `~/.drone-coordinator/` (ADR
  [042](042-coordinator-server-refactor.md)).
- **D5 — Documentation.** This ADR, an update to `AGENTS.md`, and a new
  `docs/agents/testing.md`.
- **D6 — Scripts unchanged.** The package `test` scripts do not change. The root
  `pnpm test` stays the entrypoint. A package-local run is
  `pnpm --filter <package> test`.

### Alias ordering rule

Vitest matches an alias by **prefix** and uses the **first** match. A subpath
entry must come **before** its base-package entry. If the base entry comes
first, it swallows the subpath (ADR [189](189-coordinator-wiki-tag-scaleup.md)). The
shared map lists `drone-swarm-common/wiki-storage`, `/spawner`, and `/tls`
before the base `drone-swarm-common` entry.

### Packages not changed

`drone-coordinator-ui` and `drone-swarm-project` already have configs and their
cross-package imports are type-only. A type-only import is erased at build time,
so it cannot cause a second module instance. They are left alone.

## Consequences

- A package-local run agrees with the root run. `pnpm --filter <pkg> test` is
  now correct, and it no longer writes a `knowledge-base/` directory.
- The `globalThis` store makes the knowledge-base directory process-wide. A set
  call on one module instance reaches every other instance in the process. This
  is a second line of defence: it holds even if a run has no alias map.
- The subpath aliases now work, because they are listed before the base entry.
- `.gitignore` hides accidental pollution, so `git add -A` cannot sweep a
  `knowledge-base/` directory into a commit.
- The alias map has one home. A future package alias is added once, and every
  package and the root config pick it up.

## Tests

- `drone-beacon/test/module-identity.test.ts` and
  `drone-coordinator/test/module-identity.test.ts` prove the module-identity
  invariant. They fail from a package directory when the package config is
  absent.
- `drone-swarm-common/test/wiki-storage.test.ts` proves the store is shared
  between two module instances. It fails when D3 is reverted.

## Follow-up

- `drone-swarm-common/src/spawner.ts` and `src/tls.ts` hold module-global state
  of the same shape (`spawnerConfig`, `spawnDb`, `logger`). They are not changed
  here. They are candidates for the same store-sharing treatment.
- The `drone-coordinator-ui` package-local test is flaky. That is a separate,
  pre-existing issue and is not fixed here.

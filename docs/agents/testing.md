# Testing

The workspace uses [Vitest](https://vitest.dev/) 5. Tests live in each package's
`test/` directory.

## Commands

| Command                        | Purpose                                            |
| ------------------------------ | -------------------------------------------------- |
| `pnpm test`                    | Run the whole fast suite from the repository root. |
| `pnpm test:watch`              | Watch mode.                                        |
| `pnpm test:coverage`           | Run with coverage.                                 |
| `pnpm --filter <package> test` | Run one package's suite.                           |

`pnpm test` at the repository root is the entrypoint. It uses the root
`vitest.config.ts`, which lists every package's tests under `include`.

## Every package with tests has a `vitest.config.ts`

Each package that has a `test/` directory must own a `vitest.config.ts`. The
config imports the shared module at the repository root:

```ts
import { createNodeTestConfig } from '../vitest.shared.js';

export default createNodeTestConfig({
  include: ['test/**/*.test.ts'],
});
```

`vitest.shared.ts` exports two things:

- `workspaceAliases` — the workspace package alias map, from package name to
  source entry point.
- `createNodeTestConfig(options)` — one node-shaped config that every package
  reuses. `options` takes `include`, `exclude`, `setupFiles`, and `jsx`.

### Why the config is per-package, not only at the root

Vitest applies the config it finds, or its own defaults. The root config is not
inherited by a run that starts inside a package directory. Without a
package-local config, vitest applies its defaults, which carry **no aliases**.
A bare `import('drone-swarm-common')` then resolves to
`node_modules/drone-swarm-common/dist/`, while a relative
`../../drone-swarm-common/src/index.js` import resolves to source. These are two
module instances. A test that sets module-global state on one instance does not
reach the other.

That defect made `pnpm --filter drone-beacon test` fail with 22 failures and
write a `drone-beacon/knowledge-base/` directory. The shared alias map makes
package-local resolution agree with root resolution. See ADR
[285](../adr/285-unified-vitest-workspace-aliases.md).

## Alias ordering rule

Vitest matches an alias by **prefix** and uses the **first** match. A subpath
entry must come **before** its base-package entry. If the base entry comes
first, it swallows the subpath. For example, list
`drone-swarm-common/wiki-storage` before `drone-swarm-common`. See ADR
[189](../adr/189-coordinator-wiki-tag-scaleup.md).

## Module-identity invariant

A workspace package must resolve to **one module instance** per process, no
matter which specifier a file uses — relative (`../drone-swarm-common/src/`),
bare (`drone-swarm-common`), or subpath (`drone-swarm-common/wiki-storage`). If
two specifiers resolve to two instances, module-global state diverges in
silence.

Two defences keep this invariant:

1. The shared alias map. It sends every specifier to the same source file.
2. A `globalThis` store for the knowledge-base directory in
   `drone-swarm-common/src/wiki-storage.ts`, under the registered key
   `Symbol.for('drone-swarm-common.knowledgeBaseDir')`. Two module instances in
   one process then share one value.

`drone-beacon/test/module-identity.test.ts` and
`drone-coordinator/test/module-identity.test.ts` fail when the invariant breaks.
`drone-swarm-common/test/wiki-storage.test.ts` proves the store is shared
between two module instances.

## Patterns

- Unit tests use Vitest.
- TUI component tests use `ink-testing-library`.
- Plugin tests build a mock `DronePluginRegistration` and call `register()`.
- Config tests use temporary directories.
- Never use a fixed-tick or `setTimeout` barrier before reading TUI render
  output. Poll for the expected content instead.

## Excluded tests

The root config excludes integration tests that need Docker or an LLM:
`e2e-swarm`, `coordinator-sync`, `spawn`, `inter-agent`, `agent-beacon`, and
`subagent/dispatch`. The `drone-agent` package config repeats this list, so a
package-local run skips the same files.

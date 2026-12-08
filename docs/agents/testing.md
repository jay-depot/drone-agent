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

## Integration-test readiness gating

The integration compose file declares a `healthcheck:` on every service, and
the test-runner waits on `condition: service_healthy` for all of them. A plain
`depends_on:` orders container *start* only, never *readiness*, so a cold or
loaded host could start the test-runner before a service was listening; the
swarm suites' `beforeAll` `waitForService` (~30 s) then threw and failed the
whole file. The probes use `node -e` (no image ships `curl`), and the
coordinator probe skips TLS verification (self-signed certificate; `/health` is
exempt from the mTLS middleware). The results artifact is a bind mount
`../test-results:/results` — a named volume never appears on the CI runner, so
`upload-artifact` always warned "No files were found" — fed by a vitest `json`
reporter writing `$INTEGRATION_RESULTS_DIR/integration-results.json`. See ADR
300 (`docs/adr/300-integration-test-readiness-gating.md`).

The test type-check is part of the gate: `pnpm -r build` and `vitest` do **not**
type-check test files, so run `tsc -p tsconfig.test.json` as well. See ADR 299
(`docs/adr/299-cli-help-and-test-typecheck-gap.md`).

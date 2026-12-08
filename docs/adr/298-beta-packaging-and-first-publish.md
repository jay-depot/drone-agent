---
tags: [decision, adr, packaging, npm, release, native-deps]
related:
  [
    291-coordinator-ui-bundle.md,
    259-embedding-model-registry-and-de-ollama.md,
    294-bootstrap-kb-and-playbooks.md,
  ]
---

# 298 — Beta packaging and the first npm publish

**Status**: Implemented

## Context

The first beta release has one goal: a new user can install the software and use
it. Before this change no package could be published. The repository had no
license file, no release tool, and no build hook. Two packages were `private`.
Two packages shipped their source and test files in the tarball. One package
pulled a ~700 MB machine-learning stack that it never used.

A first audit (`plan-npm-publish-readiness`) listed twelve packaging blockers.
A second audit measured which of them were still true, corrected two false
claims in the first audit, and produced the plan
`plan-beta-packaging-and-native-deps`.

## Decision

Publish these seven packages at version `0.1.0`, under the npm dist-tag `beta`.
Do not publish `drone-swarm-project`, `mcp-swarm`, `drone-swarm`, or
`drone-extension-ui-types`. Do not publish `drone-coordinator-ui`; its build
output is bundled into the `drone-coordinator` tarball (ADR 291).

**D1 — License.** Add the MIT license text to the repository root and to each of
the seven packages. A root-only license file does not travel into a tarball, so
each package needs its own copy.

**D2 — Engines.** Add `"engines": { "node": ">=22.0.0" }` to the seven packages.
Change the root README from "node.js version 24.x or higher" to "Node.js 22 or
higher". Node 22 is the only version with a green CI run.

**D3 — Build hook.** Add `"prepack": "pnpm run build"` to the seven packages,
not `prepublishOnly`. `prepack` runs on `pack` and on `publish`; `prepublishOnly`
runs only on `publish`, so the verification step (`pack --dry-run`) would not
run the build. Use the full `build` script, not `tsc -b`: the `drone-agent`
build is `tsc -b && node scripts/copy-content.mjs` and the `drone-coordinator`
build is `tsc -b && node scripts/copy-ui.mjs`, so `tsc -b` alone ships a
coordinator with no web UI and an agent with no bootstrap content.

**D4 — Publish configuration.** Add `"publishConfig": { "access": "public" }` to
the seven packages. Add `"provenance": true` only after the first publish.
`provenance: true` makes any manual `npm` or `pnpm` publish fail with
`EUSAGE … Automatic provenance generation not supported for provider: null`,
because provenance needs a supported cloud CI provider. It belongs with the CI
release workflow.

**D5 — Native dependencies.** Remove the dead `better-sqlite3` from
`drone-agent` (no source file imports it). Move `drone-swarm-common`'s
`better-sqlite3` from `dependencies` to `devDependencies` (only a test imports
it). Make `node-pty` optional and load it lazily, so the agent starts without a
C/C++ toolchain. Move the embedding module from `drone-swarm-common` to
`drone-beacon`, its only consumer, so no other package transitively pulls
`@huggingface/transformers`. Make `@huggingface/transformers` an
`optionalDependencies` entry of `drone-beacon`.

**D6 — Graceful embedding.** `initEmbedding` returns `null` when a backend
fails to start, instead of throwing. The beacon then starts, and the search
routes return HTTP 503 with "No embedding provider available". Add an optional
`embedding.enabled` flag; when it is `false` the beacon skips the setup and
hides the warning.

**D7 — READMEs.** Write the three missing READMEs (`drone-core`,
`drone-common`, `drone-swarm-common`). Add a "Native dependencies" section to
the agent, beacon, coordinator, and gateway READMEs, and a "License" section to
all seven. Correct the coordinator README's dependencies section (drop
`drone-coordinator-ui`). Fix the root README's Node version and add links to the
package READMEs.

**D8 — Version reset and publish.** Change `1.0.0` to `0.1.0` by hand in each
package. Install and configure changesets for future bumps. Publish the first
beta with plain `pnpm -r publish`, not `changeset publish`, and not
`npm publish` (npm does not rewrite the `workspace:*` protocol). Write one
`CHANGELOG.md` per package by hand.

**D9 — Verification.** Verify each tarball with `pnpm --filter <package> pack
--dry-run`: it must show `dist/`, `bin/` where declared, `dist/ui/` for the
coordinator, and `LICENSE`, and must not show `src/`, `test/`, or
`*.tsbuildinfo`. Confirm the `workspace:*` rewrite in the `drone-agent` tarball.
After the publish, install from the registry in a temporary directory.

**D10 — Bootstrap documentation.** Add a `native-dependencies` reference item to
the bootstrap knowledge base (the 18th item). Add a prerequisite step and a
common-problem entry to the `standalone-agent` and `beacon` playbooks. Add a
dated entry to `troubleshooting.md`.

**D11 — CI is deferred.** The CI release workflow (GitHub Actions with OIDC
trusted publishing) is deferred to a follow-up plan. npm has no
pending-publisher feature, so a brand-new package cannot be bootstrapped from
CI; the first publish must be traditional.

**D12 — Drop the react peer dependency.** Remove `peerDependencies.react` from
`drone-agent`. Keep `dependencies.react`.

## Consequences

- The seven packages are live on npm at `0.1.0` under the `beta` (and `latest`)
  dist-tags. `npm view <package>@beta version` prints `0.1.0` for all seven, and
  a clean `npm install drone-agent@beta` installs with no vulnerabilities.
- npm's mandatory **staged publishing** gate intercepted the publish: each
  package reserved a `0.0.0-stage` placeholder while `0.1.0` awaited a 2FA
  review, then both dist-tags moved to `0.1.0` on approval.
- An install of any swarm package no longer pulls the machine-learning stack.
  The beacon starts without an embedding backend; search returns 503.
- `provenance: true` stays deferred. It is added with the CI workflow.
- The plan memory `plan-npm-publish-readiness` is retired (its content is in the
  swarm wiki).

## Related

- [291-coordinator-ui-bundle](291-coordinator-ui-bundle.md)
- [259-embedding-model-registry-and-de-ollama](259-embedding-model-registry-and-de-ollama.md)
- [294-bootstrap-kb-and-playbooks](294-bootstrap-kb-and-playbooks.md)

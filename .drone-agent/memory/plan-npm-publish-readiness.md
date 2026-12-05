---
key: plan-npm-publish-readiness
tags:
  - plan
  - beta
  - packaging
  - npm
  - release
created: 2026-12-05T19:05:13.612Z
updated: 2026-12-05T19:05:13.612Z
---

# Plan: Publish the First Beta to npm

## Goal

Publish the first beta of the drone packages to npm. Fix all packaging blockers first.

## Why

No package has ever been published. The current state blocks a publish:

- No LICENSE file exists. Every package declares "MIT".
- Three packages have no `files` allowlist. npm then packs `src/`, `test/`, and build files.
- `drone-agent` has `files: ["dist"]`. This excludes `bin/`. The command `npx drone-agent` then breaks.
- `drone-common` and `drone-swarm-common` are `private: true`.
- No package has a build hook. The `dist` directory is in `.gitignore`. A clean publish then ships empty packages.
- No release tool is installed.

## Packages to publish

Publish these seven packages:

1. drone-core
2. drone-common
3. drone-swarm-common
4. drone-agent
5. drone-beacon
6. drone-coordinator
7. drone-gateway

Do not publish these packages in the beta: drone-swarm-project, mcp-swarm, drone-swarm, drone-extension-ui-types.

Do not publish drone-coordinator-ui. Its assets go into the drone-coordinator package. See the plan `plan-coordinator-ui-bundle`.

## Release settings

- Set the version of all seven packages to `0.1.0`.
- Publish with the dist-tag `beta`.
- Use changesets for version bumps and the changelog.
- Do the first publish by hand.
- Add a CI publish after the first publish is stable.

## Preconditions

Run the plan `plan-coordinator-ui-bundle` first. The coordinator package must contain its web assets before you publish it.

## Steps

### Step 1 — Add the LICENSE file

Create `LICENSE` at the repo root. Use the standard MIT license text. Use the project copyright holder.

### Step 2 — Add repository metadata

Add these fields to the `package.json` of each published package. Replace `<dir>` with the package directory name.

```json
"repository": { "type": "git", "url": "git+https://github.com/jay-depot/drone-agent.git", "directory": "<dir>" },
"homepage": "https://github.com/jay-depot/drone-agent#readme",
"bugs": { "url": "https://github.com/jay-depot/drone-agent/issues" }
```

Verify the repository URL with `git remote -v` before you write it.

### Step 3 — Set the version

Set `"version": "0.1.0"` in each of the seven packages. Six packages are `1.0.0` today. Do not keep `1.0.0`.

### Step 4 — Remove the private flag

Remove `"private": true` from `drone-common/package.json` and `drone-swarm-common/package.json`.

### Step 5 — Add the files allowlists

Set the `files` field in these packages:

- `drone-beacon/package.json`: `"files": ["dist", "bin"]`
- `drone-coordinator/package.json`: `"files": ["dist", "bin", "dist/ui"]`
- `drone-gateway/package.json`: `"files": ["dist", "bin"]`
- `drone-agent/package.json`: change `["dist"]` to `["dist", "bin"]`

The packages `drone-core`, `drone-common`, and `drone-swarm-common` already have `"files": ["dist"]`. Keep that value.

### Step 6 — Fix the dependency bucket

In `drone-gateway/package.json`, move `@types/better-sqlite3` from `dependencies` to `devDependencies`.

### Step 7 — Add the build hook

Add this script to each published package:

```json
"prepublishOnly": "tsc -b"
```

Note: `pnpm -r publish` runs the lifecycle scripts for each package. Run `pnpm -r build` from the repo root before you publish. This guarantees the build order.

### Step 8 — Add the missing READMEs

Add a README file to each of these packages: `drone-core`, `drone-common`, `drone-swarm-common`.

### Step 9 — Install changesets

Run these commands:

```bash
pnpm add -Dw @changesets/cli
pnpm changeset init
```

Edit `.changeset/config.json`. Set `"access": "public"`, `"baseBranch": "main"`, and `"updateInternalDependencies": "patch"`.

### Step 10 — Check the package contents

Run this command for each published package:

```bash
pnpm --filter <package> pack --dry-run
```

Check the file list. Each tarball must contain `dist` and `bin`. Each tarball must not contain `src` or `test`.

### Step 11 — Do the first publish

Run this command from the repo root:

```bash
pnpm -r --filter drone-core --filter drone-common --filter drone-swarm-common --filter drone-agent --filter drone-beacon --filter drone-coordinator --filter drone-gateway publish --tag beta --no-git-checks
```

Use `pnpm publish`. Do not use `npm publish`. The npm command does not rewrite the `workspace:` protocol. `pnpm` rewrites `workspace:*` to the exact version.

### Step 12 — Verify the publish

Run this check for each of the seven packages:

```bash
npm view drone-agent@beta version
```

Each command must show `0.1.0`.

Then install into a temporary directory:

```bash
mkdir -p /tmp/beta-check && cd /tmp/beta-check && npm init -y && npm i drone-agent@beta
npx drone-agent --help
```

### Step 13 — Add the CI release workflow

Add `.github/workflows/release.yml`. Use the `changesets/action`. Use npm OIDC trusted publishing. Do not use a long-lived token. Configure the trusted publisher on npmjs.com for each package. Do this step after Step 12.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. `pnpm --filter <package> pack --dry-run` shows `dist` and `bin` for each package. It shows no `src` and no `test`.
6. `npm view <package>@beta version` shows `0.1.0` for all seven packages.
7. `npx drone-agent --help` works after an install from the registry.

## Order

- Step 1 to Step 10: no order constraint inside this group.
- Step 11 needs `plan-coordinator-ui-bundle` complete.
- Step 11 needs Step 1 to Step 10 complete.
- Step 12 needs Step 11.
- Step 13 needs Step 12.

## Risks

- The native dependencies (`better-sqlite3`, `node-pty`, `sqlite-vec`, `tree-sitter-*`, `@huggingface/transformers`) need a build tool or a prebuilt binary at install time. Check the install on a clean machine.
- `pnpm -r publish` runs `prepublishOnly` for each package. Confirm the build order with a dry run first.
---
key: plan-npm-publish-readiness
tags:
  - plan
  - beta
  - packaging
  - npm
  - release
created: 2026-12-05T19:05:13.612Z
updated: 2026-12-05T19:05:13.612Z
---

# Plan: Publish the First Beta to npm

## Goal

Publish the first beta of the drone packages to npm. Fix all packaging blockers first.

## Why

No package has ever been published. The current state blocks a publish:

- No LICENSE file exists. Every package declares "MIT".
- Three packages have no `files` allowlist. npm then packs `src/`, `test/`, and build files.
- `drone-agent` has `files: ["dist"]`. This excludes `bin/`. The command `npx drone-agent` then breaks.
- `drone-common` and `drone-swarm-common` are `private: true`.
- No package has a build hook. The `dist` directory is in `.gitignore`. A clean publish then ships empty packages.
- No release tool is installed.

## Packages to publish

Publish these seven packages:

1. drone-core
2. drone-common
3. drone-swarm-common
4. drone-agent
5. drone-beacon
6. drone-coordinator
7. drone-gateway

Do not publish these packages in the beta: drone-swarm-project, mcp-swarm, drone-swarm, drone-extension-ui-types.

Do not publish drone-coordinator-ui. Its assets go into the drone-coordinator package. See the plan `plan-coordinator-ui-bundle`.

## Release settings

- Set the version of all seven packages to `0.1.0`.
- Publish with the dist-tag `beta`.
- Use changesets for version bumps and the changelog.
- Do the first publish by hand.
- Add a CI publish after the first publish is stable.

## Preconditions

Run the plan `plan-coordinator-ui-bundle` first. The coordinator package must contain its web assets before you publish it.

## Steps

### Step 1 — Add the LICENSE file

Create `LICENSE` at the repo root. Use the standard MIT license text. Use the project copyright holder.

### Step 2 — Add repository metadata

Add these fields to the `package.json` of each published package. Replace `<dir>` with the package directory name.

```json
"repository": { "type": "git", "url": "git+https://github.com/jay-depot/drone-agent.git", "directory": "<dir>" },
"homepage": "https://github.com/jay-depot/drone-agent#readme",
"bugs": { "url": "https://github.com/jay-depot/drone-agent/issues" }
```

Verify the repository URL with `git remote -v` before you write it.

### Step 3 — Set the version

Set `"version": "0.1.0"` in each of the seven packages. Six packages are `1.0.0` today. Do not keep `1.0.0`.

### Step 4 — Remove the private flag

Remove `"private": true` from `drone-common/package.json` and `drone-swarm-common/package.json`.

### Step 5 — Add the files allowlists

Set the `files` field in these packages:

- `drone-beacon/package.json`: `"files": ["dist", "bin"]`
- `drone-coordinator/package.json`: `"files": ["dist", "bin", "dist/ui"]`
- `drone-gateway/package.json`: `"files": ["dist", "bin"]`
- `drone-agent/package.json`: change `["dist"]` to `["dist", "bin"]`

The packages `drone-core`, `drone-common`, and `drone-swarm-common` already have `"files": ["dist"]`. Keep that value.

### Step 6 — Fix the dependency bucket

In `drone-gateway/package.json`, move `@types/better-sqlite3` from `dependencies` to `devDependencies`.

### Step 7 — Add the build hook

Add this script to each published package:

```json
"prepublishOnly": "tsc -b"
```

Note: `pnpm -r publish` runs the lifecycle scripts for each package. Run `pnpm -r build` from the repo root before you publish. This guarantees the build order.

### Step 8 — Add the missing READMEs

Add a README file to each of these packages: `drone-core`, `drone-common`, `drone-swarm-common`.

### Step 9 — Install changesets

Run these commands:

```bash
pnpm add -Dw @changesets/cli
pnpm changeset init
```

Edit `.changeset/config.json`. Set `"access": "public"`, `"baseBranch": "main"`, and `"updateInternalDependencies": "patch"`.

### Step 10 — Check the package contents

Run this command for each published package:

```bash
pnpm --filter <package> pack --dry-run
```

Check the file list. Each tarball must contain `dist` and `bin`. Each tarball must not contain `src` or `test`.

### Step 11 — Do the first publish

Run this command from the repo root:

```bash
pnpm -r --filter drone-core --filter drone-common --filter drone-swarm-common --filter drone-agent --filter drone-beacon --filter drone-coordinator --filter drone-gateway publish --tag beta --no-git-checks
```

Use `pnpm publish`. Do not use `npm publish`. The npm command does not rewrite the `workspace:` protocol. `pnpm` rewrites `workspace:*` to the exact version.

### Step 12 — Verify the publish

Run this check for each of the seven packages:

```bash
npm view drone-agent@beta version
```

Each command must show `0.1.0`.

Then install into a temporary directory:

```bash
mkdir -p /tmp/beta-check && cd /tmp/beta-check && npm init -y && npm i drone-agent@beta
npx drone-agent --help
```

### Step 13 — Add the CI release workflow

Add `.github/workflows/release.yml`. Use the `changesets/action`. Use npm OIDC trusted publishing. Do not use a long-lived token. Configure the trusted publisher on npmjs.com for each package. Do this step after Step 12.

## Validation

1. LSP reports no errors.
2. `pnpm run lint` passes.
3. `pnpm -r run build` passes.
4. `pnpm run test` passes.
5. `pnpm --filter <package> pack --dry-run` shows `dist` and `bin` for each package. It shows no `src` and no `test`.
6. `npm view <package>@beta version` shows `0.1.0` for all seven packages.
7. `npx drone-agent --help` works after an install from the registry.

## Order

- Step 1 to Step 10: no order constraint inside this group.
- Step 11 needs `plan-coordinator-ui-bundle` complete.
- Step 11 needs Step 1 to Step 10 complete.
- Step 12 needs Step 11.
- Step 13 needs Step 12.

## Risks

- The native dependencies (`better-sqlite3`, `node-pty`, `sqlite-vec`, `tree-sitter-*`, `@huggingface/transformers`) need a build tool or a prebuilt binary at install time. Check the install on a clean machine.
- `pnpm -r publish` runs `prepublishOnly` for each package. Confirm the build order with a dry run first.

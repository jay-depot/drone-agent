---
key: deps-update-rc-beta-1-2026-12-05
tags:
  - dependabot
  - pnpm
  - overrides
  - security
  - audit
  - minimum-release-age
  - supply-chain
  - ci
  - rc-branch
  - tar
  - reference
created: 2026-12-06T01:47:42.525Z
updated: 2026-12-06T01:47:42.525Z
---

drone-agent dependency sweep on branch `rc/beta-1` (2026-12-05, commit a99a9538): `pnpm audit` 54 advisories (1 critical, 28 high, 22 moderate, 3 low) across 15 packages → **0**, plus CI now runs on `rc/*`.

**Constraint (key):** the host sets pnpm `minimumReleaseAge: 1440` (24h supply-chain cooldown) globally in `~/.config/pnpm/config.yaml`, NOT in the repo. `pnpm audit --fix update`/`--fix override` resolve to the _latest_ patched versions and then add a `minimumReleaseAgeExclude` block to bypass the cooldown — a supply-chain-rule violation; also they churn/reorder unrelated manifests. Do not commit that output. Correct approach: pick the newest patched version already ≥24h old (`npm view <pkg> time --json` vs `date -u`), hand-edit, `pnpm install` (must report "Lockfile passes supply-chain policies").

**Direct-dependency lifts:** drone-agent tar 7.5→8.1.3; drone-beacon ws ^8.23.1 + minimatch ^11.0.10; drone-swarm-common ws ^8.23.1 + vitest ^5.1.2; root vitest ^5.1.2; drone-coordinator @fastify/static ^10.1.12; drone-coordinator-ui react-router-dom ^7.18.7.

**Overrides (pnpm-workspace.yaml):** added `@hono/node-server ^2.1.11`, `body-parser ^2.4.0`, `cross-spawn ^7.1.2`, `glob ^14.0.7`, `'minimatch@>=7 <11.0.10' ^11.0.10` (version-scoped — a bare override would downgrade eslintrc's minimatch@3 copy), `react-router ^7.18.7`, `systeminformation ^5.33.16`, `tar ^8.1.3`, `ws ^8.23.1`, `zod ^4.6.7`; lifted `qs ^6.17.1`, `undici ^7.30.5`, `ip-address ^10.7.7`, `hono ^4.13.23`.

**Code fix:** tar 7→8 is a breaking major — `drone-agent/src/plugins/lsp/installer.ts` `extractTarball` changed from `pipeline(Readable.from(buf), extract({cwd,strip}))` to `await extract({input: buf, cwd, strip})`; the `Readable`/`pipeline` imports were then removed as dead code. This only surfaced via `pnpm typecheck` (TS2769/TS2345), not via `pnpm -r run build`.

**CI:** `.github/workflows/codeql.yml` and `.github/workflows/integration-test.yml` both set `branches: [main, 'rc/*']` for `push` and `pull_request`.

**Validation:** build ✅, typecheck ✅, lint ✅, fast suite 4896 passed / 19 skipped ✅, audit 0 ✅, LSP clean ✅.

Related: [[drone-agent-dependabot-sweep-overrides-braces-ignore]] (2026-10-08 precedent), [[followup-braces-advisory-no-fix-released]] (GHSA-vfj7-8cjw-p6xm still unfixable, still in auditConfig.ignoreGhsas).

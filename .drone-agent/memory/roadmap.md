---
key: roadmap
tags:
  - roadmap
  - beta
  - release
  - packaging
  - npm
created: 2026-06-24T01:49:32.293Z
updated: 2026-12-08T22:20:00.000Z
---

# Beta Release Blocker Map

## Purpose

This memory tracks the work for the first beta release of the drone packages. It replaces the old phase roadmap. The completed phases are removed.

The first beta release has one goal: a new user can install the software and use it. A **beta blocker** is a task that stops this goal. All other work goes to the backlog.

## Release settings

- Version of every published package: `0.1.0`
- npm dist-tag: `beta`
- Version and changelog tool: changesets
- First publish: manual, from a developer machine
- Later publishes: CI, after the first publish is stable

## Packages

Publish these packages in the first beta:

| Package            | Note                      |
| ------------------ | ------------------------- |
| drone-core         | No internal dependencies. |
| drone-common       | Remove `private: true`.   |
| drone-swarm-common | Remove `private: true`.   |
| drone-agent        |                           |
| drone-beacon       |                           |
| drone-coordinator  |                           |
| drone-gateway      |                           |

Do not publish these packages in the first beta: `drone-swarm-project`, `mcp-swarm`, `drone-swarm`, `drone-extension-ui-types`.

Do not publish `drone-coordinator-ui`. Bundle its build output into the `drone-coordinator` package. See Workstream 2.

---

## Status summary (re-verified 2026-12-08, HEAD `7bd57482`, branch `rc/beta-1`)

The workstreams below were re-checked against the code on 2026-12-08. ADRs 298–300 now record the beta publish, the `--help` fix, and the integration-test readiness gating (added to `docs/adr/` by the 2026-12-08 ingest). The result:

| Workstream                 | Status                                             |
| -------------------------- | -------------------------------------------------- |
| 1 — Packaging and publish  | COMPLETE (2026-12-08) — 0.1.0 published (ADR 298). |
| 2 — Coordinator UI bundle  | COMPLETE (2026-12-06, `5239086`).                  |
| 3 — Coordinator UI cleanup | COMPLETE (2026-12-06, `e619f80`).                  |
| 4 — TUI feedback fixes     | COMPLETE (2026-12-05, `49088f8`, `03cfeef`).       |
| 5 — Networking edge cases  | OPEN — 1 of 10 items done.                         |
| 6 — Bootstrap overhaul     | COMPLETE (2026-12-06, ADR 294) — 18 items now.     |
| 7 — In-scope roadmap items | 5.6 done; 3.8 and 5.8 open.                        |
| Backlog                    | All items still absent.                            |

A completed workstream is not removed from this memory before the beta milestone passes.

---

## Workstream 1 — Packaging and publish ✅ COMPLETE (2026-12-08)

> **DONE 2026-12-08.** The seven packages were published at `0.1.0` under the
> `beta` and `latest` dist-tags. Executed by `plan-beta-packaging-and-native-deps`.
>
> - Publish set: `drone-core`, `drone-common`, `drone-swarm-common`, `drone-agent`,
>   `drone-beacon`, `drone-coordinator`, `drone-gateway` — all `0.1.0`.
> - `npm view <pkg>@beta version` → `0.1.0` for all seven; a clean
>   `npm install drone-agent@beta` installs and runs.
> - npm's mandatory **staged publishing** gate applied: each package showed a
>   `0.0.0-stage` placeholder while `0.1.0` waited for a 2FA review, then both
>   dist-tags moved to `0.1.0` on approval.
> - Commits on `rc/beta-1`: `486a6bc0` (metadata/license/native deps),
>   `6948beb6` (prettier), `452d96c7` (insights).
>
> **Deviations / still open:**
>
> - Item 7 (`prepublishOnly`) was implemented as `prepack: "pnpm run build"`,
>   because `tsc -b` alone ships no UI and no bootstrap content.
> - Item 4 (`bin` in `files`) is a no-op; npm always ships `bin` targets.
> - `publishConfig.provenance: true` is **deferred**, not added: it makes a
>   manual publish fail with "Automatic provenance generation not supported for
>   provider: null". Add it with the CI release workflow (Trusted Publishing).
> - Item 13 (CI release workflow) is deferred to a follow-up plan, because npm
>   cannot attach a Trusted Publisher to a package that does not exist yet.
> - `drone-agent` gained `--help`/`-h` and the CodeQL polynomial-regex in
>   `drone-core/src/macro-parser.ts` was cleared (commit `7a6b3fb5`), both for
>   the next release (`0.1.1`).
>
> **Recorded as ADR 298** (`docs/adr/298-beta-packaging-and-first-publish.md`).
> The `--help` work is **ADR 299**; the integration-test readiness fix (commit
> `5ff24429`, below) is **ADR 300**. Item 13 (CI release workflow) stays deferred
> and **has no follow-up plan yet** — it still needs a plan for Trusted Publishing
> (`id-token: write`) plus `publishConfig.provenance: true`.

Action items:

1. Add a LICENSE file at the repo root. Every package declares "MIT". No LICENSE file exists.
2. Add `repository`, `homepage`, and `bugs` fields to every published package.
3. Add a `files` allowlist to `drone-beacon`, `drone-coordinator`, and `drone-gateway`. These packages have no `files` field. Without it, npm packs `src/`, `test/`, and `*.tsbuildinfo`.
4. Add `bin` to the `files` array of `drone-agent`. The current value is `["dist"]`. It excludes `bin/`. The command `npx drone-agent` then breaks.
5. Remove `private: true` from `drone-common` and `drone-swarm-common`.
6. Add a `publishConfig` block where needed. No package has one today.
7. Add a `prepublishOnly` script to every published package. The script must run the build. The directory `dist/` is gitignored. Without the script, npm packs an empty package.
8. Move `@types/better-sqlite3` from `dependencies` to `devDependencies` in `drone-gateway`.
9. Add a README to every published package. These packages have no README: `drone-core`, `drone-common`, `drone-swarm-common`, `drone-swarm`, `drone-extension-ui-types`, `drone-coordinator-ui`.
10. Use `pnpm publish` for every publish. Do not use `npm publish`. The npm command does not rewrite the `workspace:` protocol.
11. Install and configure changesets.
12. Publish the first beta by hand: `pnpm changeset publish --tag beta`.
13. Add a GitHub Actions release workflow. Use OIDC trusted publishing. Do this immediately after the first manual publish.

Check the native dependencies:

- `better-sqlite3`: `drone-agent`, `drone-beacon`, `drone-coordinator`, `drone-swarm-common`, `drone-gateway`
- `node-pty`: `drone-agent`
- `sqlite-vec`, 8 tree-sitter grammars, `web-tree-sitter`: `drone-beacon`
- `@huggingface/transformers`: `drone-swarm-common`

> **Re-verified 2026-12-08 — 10 of 11 items NOT DONE, 1 PARTIAL. Nothing landed since 2026-12-05.**
>
> - Items 1, 2, 4, 5, 6, 7, 8, 10, 11, 13: not done. No `LICENSE`, no repository metadata, no `prepublishOnly`, no `publishConfig`, no `.changeset/`, no release workflow (only `codeql.yml` and `integration-test.yml` in `.github/workflows/`).
> - Item 3: PARTIAL. `drone-coordinator/package.json` now has `"files": ["dist", "bin", "dist/ui"]`. `drone-beacon` and `drone-gateway` still have no `files` field.
> - Item 8: `@types/better-sqlite3` is still in `dependencies` in `drone-gateway/package.json`.
> - Item 9: correction. The list mixes published and unpublished packages. The packages that stay unpublished (`drone-swarm`, `drone-extension-ui-types`, `drone-coordinator-ui`) do not need a README for the beta. The published packages that need one are `drone-core`, `drone-common`, `drone-swarm-common`.
> - Native-dependency claims: all confirmed present where claimed. One note — `pnpm-workspace.yaml` sets `allowBuilds` so the tree-sitter packages build as WASM only, not native.

---

## Workstream 2 — Coordinator UI bundle ✅ COMPLETE (2026-12-06)

The `drone-coordinator` package serves the `drone-coordinator-ui` web app. Today the coordinator reads the UI build output from a sibling path. A published coordinator package cannot find it. The UI package stays unpublished.

Action items:

1. Add a build step that copies `drone-coordinator-ui/dist` into `drone-coordinator/dist/ui`.
2. Add a first branch to `resolveUiDistPath()` in `drone-coordinator/src/index.ts` (line 326). The branch must check `path.join(__dirname, 'ui')`.
3. Remove the `drone-coordinator-ui` dependency from `drone-coordinator/package.json`.
4. Add `dist/ui` to the `files` allowlist of `drone-coordinator`.
5. Fix the Docker runtime stage. The stage copies a dangling symlink. It has no UI assets.

> **Re-verified 2026-12-08 — all 5 items DONE (commit `5239086`, "feat(coordinator): bundle web UI into the coordinator package (#169)").**
>
> - Item 1: `drone-coordinator/package.json` build script is `tsc -b && node scripts/copy-ui.mjs`; `scripts/copy-ui.mjs` copies `drone-coordinator-ui/dist` to `dist/ui`.
> - Item 2: `resolveUiDistPath()` at `drone-coordinator/src/index.ts:326` checks `path.join(__dirname, 'ui')` first.
> - Item 3: `drone-coordinator-ui` is no longer a dependency of `drone-coordinator`.
> - Item 4: `drone-coordinator/package.json` has `"files": ["dist", "bin", "dist/ui"]`.
> - Item 5: `docker/drone-coordinator.Dockerfile` runtime stage removes the `drone-coordinator-ui` path instead of copying a dangling symlink.

---

## Workstream 3 — Coordinator UI cleanup (Tier 1) ✅ COMPLETE (2026-12-06)

Do only these items before the beta. Defer the refactors. See the backlog.

Action items:

1. Fix `settings.tsx`. The page shows the coordinator status as `"ok"` (line 63). Read the status from the health payload.
2. Fix the favicon. `index.html` (line 5) links `/vite.svg`. No `public/` directory exists. The request returns 404. Add a favicon or remove the link.
3. Untrack `dist/` in the UI package.
4. Remove unused dependencies: `lucide-react`, `postcss`, `autoprefixer`, `shadcn`.
5. Remove one of the two animation libraries. `index.css` imports `tw-animate-css` (line 2) and `tailwindcss-animate` (line 6).
6. Delete `components/ui/scroll-area.tsx`. Nothing imports it.
7. Delete `components/ui/tabs.tsx`. Nothing imports it.
8. Delete or rename `pages/trust.test.tsx`. The file tests no page named "trust".

> **Re-verified 2026-12-08 — 7 of 8 items DONE; item 4 is corrected, not done as written (commit `e619f80`, "Coordinator UI cleanup (Tier 1) (#173)").**
>
> - Item 1: `settings.tsx` reads `/health` and renders `health?.status ?? '—'`. No hardcoded `"ok"`.
> - Item 2: `index.html` links `/src/assets/favicon.svg`; the file exists. The `/vite.svg` link is gone.
> - Item 3: `dist/` is untracked (`git log -- drone-coordinator-ui/dist` is empty).
> - Item 4: CORRECTED. `lucide-react`, `postcss`, and `autoprefixer` are removed. `shadcn` stays, because `index.css` does `@import 'shadcn/tailwind.css'`. The original item was wrong to call `shadcn` unused.
> - Item 5: only `tw-animate-css` remains; `tailwindcss-animate` is removed.
> - Items 6, 7, 8: `scroll-area.tsx`, `tabs.tsx`, and `pages/trust.test.tsx` are all gone, with no remaining imports.

---

## Workstream 4 — TUI feedback fixes ✅ COMPLETE (2026-12-05)

Action items:

1. Fix the event seam. This is the base fix for items 2 and 3.
   - Emit a per-call result event as each tool promise resolves. Use the reserved singular `toolResult` event. Nothing emits it today.
   - Add a `callId` field to the `toolProgress` event. The event has no call id today.
   - Change `drone-agent/src/runtime/conversation-service.ts`. The tool loop uses `Promise.all` (lines 826-850). It emits one `toolResultBatch` after all calls resolve (lines 946-956).
   - Change the event type in `drone-core/src/session-types.ts`.
   - Run `pnpm -r run build` after the `drone-core` change. Dependent packages read the built output.
2. Commit each finished tool call to the static zone at once.
   - Change the `toolResultBatch` handler in `drone-agent/src/tui/app.tsx` (lines 392-457). Commit each call on its own event. Today the handler commits the whole batch in one loop (lines 445-453).
3. Fix the subagent in-progress feedback.
   - Route progress by call id. The current code matches by tool name (`app.tsx:252-254`). Two parallel subagent calls collide.
   - Do not drop progress when a tool has no render component (`app.tsx:329`).
   - Improve `SubagentDispatchBlock.tsx`. The block shows only the last action line. Show more activity.
4. Change the `file__read` result block.
   - Raise the preview cap from 10 to 21 lines.
   - If the content has 21 lines or fewer, show all lines.
   - If the content has 22 lines or more, show the first 10 lines, then an ellipsis line, then the last 10 lines.
5. Change the `file__apply_diff` result block.
   - Add the line-numbered red/green diff snippet. The original design planned this. Only a one-line diffstat shipped.
   - Show the `-` and `+` lines with context and line numbers. Use red and green from `state.scheme`.

> **Re-verified 2026-12-08 — all 5 items DONE (commits `49088f8` (#167), `03cfeef` (#170), `ef3d79c` (#175, ADR 297)).**
>
> - Item 1: `drone-core/src/session-types.ts` has the `toolResult` event with `callId` and the `toolProgress` event with `callId`. `conversation-service.ts` emits `toolResult` as each call resolves. The `toolResultBatch` event stays as a fallback.
> - Item 2: the handler moved out of `app.tsx` to `drone-agent/src/tui/hooks/useConversationEventBridge.tsx` (ADR 293, commit `116d1c25`). It commits each call on its own event. The old `app.tsx:392-457` line numbers no longer apply.
> - Item 3: progress routes by `callId`. Progress is not dropped without a render component. `SubagentDispatchBlock.tsx` shows up to 5 action rows.
> - Item 4: `FileReadBlock.tsx` uses `MAX_PREVIEW_LINES = 21`, `ELIDE_HEAD = 10`, `ELIDE_TAIL = 10`, with an ellipsis line. The thresholds match the item.
> - Item 5: `FileApplyDiffBlock.tsx` parses the patch, numbers the lines, and colors `+` with `scheme.success` and `-` with `scheme.error`.

---

## Workstream 5 — Networking edge cases (OPEN)

Action items, in order of likelihood:

1. Fix the HTTPS default mismatch. The coordinator defaults to HTTPS on. The beacon dials the coordinator over HTTP by default. A default install cannot connect. The beacon logs "Running in offline mode".
   - `drone-coordinator/src/index.ts:126` — coordinator `useHttps: true`
   - `drone-beacon/src/index.ts:152` — beacon `coordinatorUseHttps` is off unless `COORDINATOR_HTTPS=true`
   - Decide one rule for the outbound HTTPS setting.
2. Make `useHttps` in the config file work, or remove it.
   - The key is declared and allowlisted in `drone-swarm-common/src/config-file.ts` (lines 111, 127, 384).
   - No code reads it. This is a config lie.
3. Fix the beacon default coordinator port. The beacon uses 3458 (`drone-beacon/src/index.ts:259-261`). The coordinator listens on 3456 (`drone-coordinator/src/index.ts:73`).
4. Fix spawning when the beacon uses HTTPS.
   - The spawner passes no HTTPS flag (`drone-swarm-common/src/spawner.ts:118-131`).
   - `getBeaconUrl()` always returns `http://` (`drone-beacon/src/routes/context.ts:71`).
5. Add TLS trust to the agent-to-beacon path.
   - The plugin uses plain `fetch()` and `new WebSocket()` with no CA or pin.
   - A self-signed HTTPS beacon is rejected.
6. Fix the loopback default in `drone-swarm-project` and `mcp-swarm`. Both default to the coordinator web port 8080 on loopback.
7. Add a timeout to the beacon-to-coordinator HTTP client. There is no default timeout.
8. Pin the coordinator certificate on the beacon reverse-channel WebSocket.
9. Document or fix the beacon WebSocket local-only rule. The rule rejects agents on non-RFC1918 addresses.
10. Fix the beacon identity on first run. The id defaults to `beacon-${Date.now()}`. Each run makes a new keypair. The certificate SAN covers only `localhost` and `127.0.0.1`.

> **Re-verified 2026-12-08 — 1 of 10 items done (item 9). The other 9 items are open. Line numbers below are current.**
>
> - Item 1: OPEN. Coordinator `drone-coordinator/src/index.ts:126` `useHttps: true`. Beacon `drone-beacon/src/index.ts:152` `coordinatorUseHttps: process.env.COORDINATOR_HTTPS === 'true'`. The defaults still disagree. The coordinator `--help` text was fixed, but the behaviour was not.
> - Item 2: OPEN. `useHttps` is still declared (`config-file.ts:111`), allowlisted (`:127`), and validated (`:384`), and no code reads it.
> - Item 3: OPEN. Beacon `drone-beacon/src/index.ts:259-261` uses `DEFAULT_PORT + 1` (=3458). Coordinator `drone-coordinator/src/index.ts:78` uses 3456.
> - Item 4: OPEN. `spawner.ts:118-131` passes only `--beacon-host`/`--beacon-port`, no scheme flag. `routes/context.ts:71` still returns `http://`. Latent today, because the agent's swarm plugin also defaults `beaconUseHttps` to false.
> - Item 5: OPEN. Plain `fetch()` (`plugins/swarm/connect.ts`, `providers.ts`, `hooks.ts`) and plain `new WebSocket()` (`plugins/swarm/websocket.ts:41`), with no CA or pin.
> - Item 6: CONFIRMED as written. `drone-swarm-project/src/config.ts:52` and `mcp-swarm/src/index.ts:45` both default to `http://127.0.0.1:8080`.
> - Item 7: OPEN. `drone-beacon/src/coordinator-client.ts` passes no `timeoutMs`. The capability exists in `coordinator-fetch.ts`; the beacon does not use it.
> - Item 8: OPEN. `drone-beacon/src/coordinator-ws.ts:88-91` sets `rejectUnauthorized: false` with no pin. Its comment "verified via fingerprint pinning elsewhere" is false. The beacon-to-coordinator HTTP client does pin (ADR 122); this reverse-channel WebSocket does not.
> - Item 9: ✅ DONE. `drone-beacon/src/ws-server.ts:13-33` accepts loopback, RFC1918, and link-local addresses, with `::ffff:` stripping. The policy is documented in ADR 175 and pinned by `drone-beacon/test/ws-server.test.ts`.
> - Item 10: OPEN. Beacon id is `beacon-${Date.now()}` (`drone-beacon/src/index.ts:137`). `loadOrCreateIdentity` regenerates the keypair when the id changes (`drone-swarm-common/src/identity.ts:60`). The certificate SAN is `DNS:localhost,IP:127.0.0.1` (`drone-swarm-common/src/tls.ts:66`). Note: the certificate itself is stable across runs; only the Ed25519 identity churns.

---

## Workstream 6 — Bootstrap overhaul (COMPLETE, 2026-12-06)

Done on branch `feat/bootstrap-plugin-overhaul` as plan-bootstrap-kb-and-playbooks
(ADR 294). `first-run.tsx` is unchanged. The bootstrap plugin is now a knowledge
base plus setup playbooks, reached through the `bootstrap__list` and
`bootstrap__read` tools and a `# Bootstrap` header prompt fragment. The plugin
stays opt-in (`--plugin bootstrap`).

Delivered:

- Knowledge base: 8 reference items and 7 playbooks under
  `drone-agent/src/plugins/bootstrap/content/`, listed in one `manifest.json`.
- Two tools: `bootstrap__list` and `bootstrap__read`, plus the `# Bootstrap`
  fragment that hides the templates.
- The `cron` plugin: marker-keyed, idempotent entries. `readCrontab`,
  `hasEntry`, `ensureEntry` (replace, never append), `removeEntry`. Offers the
  `DroneCronCapability`. Tools `cron__list`, `cron__ensure`, `cron__remove`.
  Crontab only. This fixes the old duplicate-append bug.
- `config__merge` on the config plugin, for the coordinator `sessionEnd` trigger.
- Memory ingest fully decomposed into the `memory-ingest` playbook (general tools
  only; no installer tool).

Removed: `bootstrap__analyze` + project-detect.ts; swarm-memory.ts +
swarm-memory-scripts.ts; the `bootstrap__project` / `bootstrap__user` /
`bootstrap__swarm-memory` workflows; their test.

> **Re-verified 2026-12-08 — COMPLETE, all claims confirmed.**
>
> - `content/manifest.json` **now lists 18 items: 9 reference, 7 playbook, 2 template** — the `native-dependencies` reference item was added during Workstream 1 (commit `bc45528e`). A test asserts the count (`drone-agent/test/plugins/bootstrap/content-manifest.test.ts`, expects `18`).
> - `bootstrap__list`, `bootstrap__read`, and the `# Bootstrap` fragment are registered. The fragment hides the templates.
> - The `cron` plugin is present with `readCrontab`, `hasEntry`, `ensureEntry` (replaces, never appends), `removeEntry`, the `DroneCronCapability`, and the three tools. Crontab only.
> - `config__merge` is registered on the config plugin.
> - `content/playbooks/memory-ingest.md` uses general tools only. No install tool exists.
> - The plugin is `defaultEnabled: false`.
> - All listed removals are gone: no `project-detect.ts`, no `swarm-memory*.ts`, no removed workflows.

---

## Workstream 7 — In-scope roadmap items

1. Item 3.8 — HTTPS default. See Workstream 5, items 1 and 2. **OPEN.**
2. Item 5.6 — general swarm setup. The playbook model replaces this item. See Workstream 6. **RESOLVED (2026-12-06).**
3. Item 5.8 — pre-mount check-in. Decide if some tools are always available. The mechanism exists. No default policy exists. **OPEN.**

> **Re-verified 2026-12-08.**
>
> - Item 3.8: open. See Workstream 5, items 1 and 2.
> - Item 5.6: resolved. The swarm-setup playbook is `content/playbooks/multi-agent-swarm.md` (listed in the manifest as `multi-agent-swarm`). There is no playbook named `swarm-setup`.
> - Item 5.8: open. The mechanism exists (`premountedTools` in `drone-core/src/persona-types.ts:59`, `applyToolPremount()` in `persona/index.ts:98`, `listMountedTools` in `plugin-system.ts:232`). The only always-available tools are the three `runtime__*` meta-tools (`plugin-engine.ts:1025-1029`). There is no global default policy and no check-in step. See the plan seed `plan-seed-premount-checkin`.

---

## Backlog (after the beta)

- Item 4.5 — mention router control surface
- Item 4.6 — Telegram service adapter
- Item 4.7 — Slack service adapter
- Item 5.1 — conversation log migration
- Item 5.2 — automated learning loop
- Item 5.7 — MCP description cache: tool-list hash, manual refresh, TTL
- Item 5.10.2 — LLM-assisted LSP server suggestion
- UI Tier 2 refactors:
  - Merge the three list pages (personas, skills, macros) into one component.
  - Extract a `useDeleteResource` hook. It removes about 11 copies.
  - Adopt or delete the `useApi` hook.
  - Merge the two skill editors.
  - Move raw form controls to the shared components.
- Publish the deferred packages: `drone-swarm-project`, `mcp-swarm`, `drone-swarm`, `drone-extension-ui-types`.
- **POST-1.0: adopt the MCP SDK v2 package `@modelcontextprotocol/client` and move the MCP client onto the SDK.** Today the MCP plugin hand-rolls its transport and uses only the SDK's `client/auth` module (ADR 296, pinned `@modelcontextprotocol/sdk@1.32.1`). Moving the whole client onto SDK v2 would replace the hand-rolled transport and the deferred-loading plumbing. Priority: post-1.0.
- **POST-1.0 / open question: CIMD (Client ID Metadata Documents).** CIMD needs a hosted HTTPS client-metadata document; drone-agent hosts none, so CIMD is not supported (ADR 296 limits). Keep the question open — adopting it needs an HTTPS-hosted metadata document.

> **Re-verified 2026-12-08 — every backlog item is still absent, with two partial exceptions.**
>
> - 4.5, 4.6, 4.7: absent. The gateway registers only `persona-assignment`, `discard`, and `swarm-console`. `mention-router` appears only in a comment in `drone-gateway/src/types.ts`. No Telegram or Slack adapter, and no SDK dependency.
> - 5.1: absent. The migration `AssetType` is `'persona' | 'skill' | 'insight' | 'principle' | 'wiki' | 'macro'`. It has no conversation/session/log member.
> - 5.2: absent. No per-turn review and no automatic insight or skill creation. The self-improvement tools stay manual.
> - 5.7: PARTIAL. `server-description.ts` has `PROMPT_VERSION = 2` and the `promptVersion` cache-miss branch. It has no tool-list hash, no TTL, and no manual refresh tool.
> - 5.10.2: absent. No LLM-assisted LSP server suggestion.
> - UI Tier 2: (a) absent, (b) absent, (c) absent — `useApi` is a dead hook kept alive only by its own test, (d) absent, (e) PARTIAL — `Input` and `Button` are adopted; raw `textarea`/`select` controls remain.
> - Deferred packages: still `private: true` (`drone-swarm-project`, `mcp-swarm`, `drone-swarm`, `drone-extension-ui-types`).
> - MCP SDK v2 / CIMD: absent. The SDK is pinned at `1.32.1`, the transport is hand-rolled, and CIMD is documented as unsupported.

---

## Validation

These are the beta release gates. The beta has already been published (2026-12-08); keep these as the standing gate for the next release and for any change to the release path.

1. LSP reports no errors.
2. `pnpm run lint` passes with no errors.
3. `pnpm -r run build` passes with no errors.
4. `pnpm run test` passes.
5. `tsc -p tsconfig.test.json` passes — a build and a test run do **not** type-check test files (ADR 299).
6. A test install of each published package succeeds from the registry.
7. The command `npx drone-agent --help` prints usage and exits 0 (ADR 299; ships in `0.1.1`).
8. The coordinator serves the web UI from the published package.
9. The `integration-tests` CI job is green — the compose services are readiness-gated since commit `5ff24429` (ADR 300).

---

_Last updated: 2026-12-08 (HEAD `7bd57482`). Re-checked after the 2026-12-08 ingest: Workstream 6’s manifest is now 18 items (9 reference — the `native-dependencies` item); Workstream 1 now cites ADR 298 and the `--help`/integration fixes (ADRs 299, 300); the Validation section gained the test-type-check, `--help`, and green-CI gates; the CI release workflow (WS1 item 13) is flagged as a deferred follow-up with no plan yet. No completed workstream is removed before the beta milestone passes. Prior audit: 2026-12-08 against HEAD `ef3d79c`._

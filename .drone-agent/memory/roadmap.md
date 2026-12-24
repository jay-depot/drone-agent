---
key: roadmap
tags:
  - roadmap
  - beta
  - release
  - packaging
  - npm
created: 2026-06-24T01:49:32.293Z
updated: 2026-12-23T03:43:53.185Z
---

# Beta Release Blocker Map

## Purpose

This memory tracks the work for the first beta release of the drone packages. It replaces the old phase roadmap. The completed phases are removed.

The first beta release has one goal: a new user can install the software and use it. A **beta blocker** is a task that stops this goal. All other work goes to the backlog.

## Release settings

- Version of every published package: `0.1.1` (published to the `beta` dist-tag, 2026-12-21). `0.1.2` is cut in-tree but not yet published.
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

## Current position (2026-12-21)

The first beta is PUBLISHED, and `0.1.1` is now PUBLISHED too. All seven packages serve `0.1.1` on the `beta` dist-tag (verified 2026-12-21 with `npm view <pkg>@beta version`). `drone-agent`'s `latest` tag still points at `0.1.0`; only `beta` moved. Every workstream is complete, and the networking/security overhaul (ADRs 313–317) is MERGED into `rc/beta-1` — commit `1415996a` ("Swarm CA node identity + `ca`-based TLS pinning (ADR 316/317) (#178)", merged 2026-12-10). The `feat/swarm-ca`, `feat/tls-pinning-via-ca`, and `feat/extension-cert-renewal` branches are leftovers: each carries only memory/doc commits ahead of `rc/beta-1`.
The tree has moved on since this memory was written. ADRs 318–334 have landed (see "Landed after the last update" and "Landed 2026-12-15 → 2026-12-21" below). Every workspace package is now at `0.1.2` in-tree: the queued changesets were folded into a 0.1.2 cut on 2026-12-21 (commit `c1bc831f`). `0.1.2` is cut but NOT published.

**NEXT ACTION ITEM — the last remaining Workstream 8 item:** the coordinator manages its own beacon (stdio key confirmation). The other two are DONE — deleting `beacon_trust.tls_fingerprint` + CA-only enforcement (ADR 332), and RAM-only session keys (ADR 333). See Workstream 8.

**TABLED (keep visible, do not start yet):**

- WS1 item 13 — CI release workflow (Trusted Publishing + `publishConfig.provenance`). Tabled until Workstream 8 is done.
- **Publish `0.1.2`.** The release is CUT in-tree (all 12 packages at `0.1.2`, changeset queue empty) but not yet published to the `beta` dist-tag; the seven publishable packages still serve `0.1.1` on npm. Publish when ready.

**CLOSED:**

- The CodeQL `js/disabling-certificate-validation` alerts are CONFIRMED CLEAR (2026-12-21). The CodeQL workflow (`.github/workflows/codeql.yml`) scans `rc/*` branches as well as `main`, so the alerts were verifiable on the release branch, not only after a merge to `main`.
- `0.1.1` is published (all seven packages on the `beta` dist-tag).
- The missing `drone-swarm-common` changeset is written into `drone-swarm-common/CHANGELOG.md` (commit `d77e3c38`).

| Workstream                 | Status                                                                                                                                                                                                         |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1 — Packaging and publish  | COMPLETE (2026-12-08) — 0.1.0 published (ADR 298); 0.1.1 published 2026-12-21. Item 13 (CI release workflow) still deferred.                                                                                   |
| 2 — Coordinator UI bundle  | COMPLETE (2026-12-06, `5239086`).                                                                                                                                                                              |
| 3 — Coordinator UI cleanup | COMPLETE (2026-12-06, `e619f80`).                                                                                                                                                                              |
| 4 — TUI feedback fixes     | COMPLETE (2026-12-05, `49088f8`, `03cfeef`).                                                                                                                                                                   |
| 5 — Networking edge cases  | COMPLETE and MERGED into `rc/beta-1` (2026-12-10, `1415996a`) — all ten items closed (4/5/7/8/10 via ADRs 313/314/315; pinning later rewritten by ADR 316, extended by ADR 317); item 6 confirmed as designed. |
| 6 — Bootstrap overhaul     | COMPLETE (2026-12-06, ADR 294) — 18 items now.                                                                                                                                                                 |
| 7 — In-scope roadmap items | COMPLETE — 3.8 (ADR 302), 5.6 (Workstream 6), 5.8 (ADR 301).                                                                                                                                                   |
| 8 — TLS trust chain / CA   | MERGED (2026-12-10, `1415996a`, #178) — ADRs 316/317 landed on `rc/beta-1`.                                                                                                                                    |
| Backlog                    | All items still absent.                                                                                                                                                                                        |

A completed workstream stays in this memory while the beta milestone is open.

> **Memory drift note (2026-12-09).** Commit `1849c952` (the Workstream 7 execution) overwrote this memory with a stale, pre-audit copy. That copy restored the duplicate "Release settings"/"Packages" block and the duplicate footer line, and dropped the status summary. The 2026-12-08 re-verification (commits `dbd961a4`, `de5bee37`, `f98c8e93`) was correct and is restored here, with the Workstream 7 outcome added. Re-read a memory file after any plan that edits it.

---

## Workstream 1 — Packaging and publish ✅ COMPLETE (2026-12-08)

> **DONE 2026-12-08.** The seven packages were published at `0.1.0` under the `beta` and `latest` dist-tags. Executed by `plan-beta-packaging-and-native-deps`. `npm view <pkg>@beta version` prints `0.1.0` for all seven; a clean `npm install drone-agent@beta` installs and runs. npm's mandatory staged-publishing gate applied. Commits on `rc/beta-1`: `486a6bc0`, `6948beb6`, `452d96c7`.
>
> **Deviations / still open:**
>
> - Item 7 (`prepublishOnly`) was implemented as `prepack: "pnpm run build"`, because `tsc -b` alone ships no UI and no bootstrap content.
> - Item 4 (`bin` in `files`) is a no-op; npm always ships `bin` targets.
> - `publishConfig.provenance: true` is **deferred**: it makes a manual publish fail with "Automatic provenance generation not supported for provider: null". Add it with the CI release workflow (Trusted Publishing).
> - Item 13 (CI release workflow) is deferred to a follow-up plan, because npm cannot attach a Trusted Publisher to a package that does not exist yet. **No follow-up plan exists yet.**
> - `drone-agent` gained `--help`/`-h` and the CodeQL polynomial-regex in `drone-core/src/macro-parser.ts` was cleared (commit `7a6b3fb5`), both for the next release (`0.1.1`).
>
> **Recorded as ADR 298** (`docs/adr/298-beta-packaging-and-first-publish.md`). The `--help` work is **ADR 299**; the integration-test readiness fix (commit `5ff24429`) is **ADR 300**.
>
> **Native dependencies as implemented:** the dead `better-sqlite3` was removed from `drone-agent`; `drone-swarm-common`'s moved to `devDependencies`; `node-pty` is optional and lazily imported; the embedding module moved from `drone-swarm-common` to `drone-beacon` (its only consumer); `@huggingface/transformers` is an `optionalDependencies` entry of `drone-beacon`. `pnpm-workspace.yaml` `allowBuilds` lets only `better-sqlite3`, `node-pty`, and `onnxruntime-node` run install scripts; the tree-sitter bindings are WASM-only.

Action items (all now done):

1. Add a LICENSE file at the repo root and in each of the seven packages. Done (MIT, `Copyright (c) 2026 Jason DePeaux`).
2. Add `repository`, `homepage`, and `bugs` fields to every published package. Done.
3. Add a `files` allowlist to `drone-beacon`, `drone-coordinator`, and `drone-gateway`. Done.
4. Add `bin` to the `files` array of `drone-agent`. Done (a no-op; npm always ships `bin` targets).
5. Remove `private: true` from `drone-common` and `drone-swarm-common`. Done.
6. Add a `publishConfig` block where needed. Done (`{ "access": "public" }` on all seven).
7. Add a `prepublishOnly` script to every published package. Done as `prepack: "pnpm run build"`.
8. Move `@types/better-sqlite3` from `dependencies` to `devDependencies` in `drone-gateway`. Done.
9. Add a README to every published package. Done (`drone-core`, `drone-common`, `drone-swarm-common`).
10. Use `pnpm publish` for every publish. Done (`pnpm -r publish --tag beta`).
11. Install and configure changesets. Done.
12. Publish the first beta by hand. Done (2026-12-08).
13. Add a GitHub Actions release workflow (OIDC trusted publishing). **DEFERRED — no plan yet. TABLED until Workstream 8 is done; keep visible.**

Check the native dependencies:

- `better-sqlite3`: `drone-beacon`, `drone-coordinator`, `drone-gateway` (removed from `drone-agent`; `drone-swarm-common` devDependencies)
- `node-pty`: `drone-agent` (optional, lazy)
- `sqlite-vec`, 8 tree-sitter grammars, `web-tree-sitter`: `drone-beacon`
- `@huggingface/transformers`: `drone-beacon` (optional; moved from `drone-swarm-common`)

---

## Workstream 2 — Coordinator UI bundle ✅ COMPLETE (2026-12-06)

The `drone-coordinator` package serves the `drone-coordinator-ui` web app. The UI package stays unpublished; its build output is bundled into the coordinator tarball.

Action items (all done, commit `5239086`):

1. Add a build step that copies `drone-coordinator-ui/dist` into `drone-coordinator/dist/ui`. Done (`scripts/copy-ui.mjs`).
2. Add a first branch to `resolveUiDistPath()` in `drone-coordinator/src/index.ts` that checks `path.join(__dirname, 'ui')`. Done.
3. Remove the `drone-coordinator-ui` dependency from `drone-coordinator/package.json`. Done.
4. Add `dist/ui` to the `files` allowlist of `drone-coordinator`. Done.
5. Fix the Docker runtime stage. Done.

---

## Workstream 3 — Coordinator UI cleanup (Tier 1) ✅ COMPLETE (2026-12-06)

Done in commit `e619f80` (#173). Tier 2 refactors deferred to the backlog.

Action items:

1. Fix `settings.tsx` to read the status from the health payload. Done.
2. Fix the favicon. Done (`/src/assets/favicon.svg`).
3. Untrack `dist/` in the UI package. Done.
4. Remove unused dependencies. Done for `lucide-react`, `postcss`, `autoprefixer`. **`shadcn` was NOT removed** — `index.css` does `@import 'shadcn/tailwind.css'`; the original item was wrong to call it unused.
5. Remove one of the two animation libraries. Done (`tw-animate-css` stays; `tailwindcss-animate` removed).
6. Delete `components/ui/scroll-area.tsx`. Done.
7. Delete `components/ui/tabs.tsx`. Done.
8. Delete or rename `pages/trust.test.tsx`. Done.

---

## Workstream 4 — TUI feedback fixes ✅ COMPLETE (2026-12-05)

Done in commits `49088f8` (#167), `03cfeef` (#170), `ef3d79c` (#175, ADR 297).

Action items:

1. Fix the event seam: emit a per-call `toolResult` event with a `callId`, and add `callId` to `toolProgress`. Done.
2. Commit each finished tool call to the static zone at once. Done; the handler lives in `drone-agent/src/tui/hooks/useConversationEventBridge.tsx`.
3. Fix the subagent in-progress feedback (route by call id, do not drop progress). Done; `SubagentDispatchBlock.tsx` shows up to 5 action rows.
4. Change the `file__read` result block. Done (`FileReadBlock.tsx`, `MAX_PREVIEW_LINES = 21`, `ELIDE_HEAD = 10`, `ELIDE_TAIL = 10`).
5. Change the `file__apply_diff` result block. Done (`FileApplyDiffBlock.tsx` renders a line-numbered red/green diff).

---

## Workstream 5 — Networking edge cases (COMPLETE, 2026-12-10)

Action items, in order of likelihood. **Items 1, 2, and 3 are DONE** (2026-12-08, ADR 302, plan `plan-ws7-https-defaults-and-premount`): the beacon dials the coordinator over HTTPS on port 3456 by default, a shared constant (`drone-swarm-common/src/coordinator-defaults.ts`) holds both defaults so they cannot drift, and the `useHttps` config key is deleted. **Item 9 is DONE** (ADR 175). **Item 6 is confirmed as designed; do not change it.** Items 4, 5, 7, 8, and 10 are DONE (2026-12-09/10, ADRs 313/314/315, on `feat/tls-pinning-via-ca`; the pinning mechanism was later rewritten by ADR 316 and extended into the Swarm CA by ADR 317). All of it is MERGED into `rc/beta-1` (`1415996a`, 2026-12-10).

1. Fix the HTTPS default mismatch. **DONE (ADR 302, commit `1849c952`).** Both sides read `DEFAULT_COORDINATOR_USE_HTTPS`; the beacon dials HTTPS on 3456 by default with a `--no-coordinator-https` opt-out.
2. Make `useHttps` in the config file work, or remove it. **DONE (ADR 302).** The key is deleted from `ServerConfigFile`, `ALLOWED_KEYS`, and the validator; a config file that contains it is rejected with `unknown key "useHttps"`.
3. Fix the beacon default coordinator port. **DONE (ADR 302).** The beacon default is `DEFAULT_COORDINATOR_PORT` (3456).
4. Fix spawning when the beacon uses HTTPS. **DONE (ADRs 313/315).** `SpawnerConfig` gained `useHttps`/`beaconCertPath`; `spawnAgent` appends `--beacon-https`/`--beacon-cert-path`; `getBeaconUrl()` is scheme-aware (`setBeaconUseHttps`).
5. Add TLS trust to the agent-to-beacon path. **DONE (ADR 313; rewritten by ADR 316).** The agent pins the beacon cert — first by fingerprint (remote = TOFU), now `ca: <beacon PEM>` via one `createPinnedFetch` plus the `ws` library; `beacon-trust.ts` resolves `swarm.beaconCertPath`. Every swarm dial site routes through the pinned fetch (SwarmMemoryRetriever and the migration module included).
6. Fix the loopback default in `drone-swarm-project` and `mcp-swarm`. **CONFIRMED as designed; do not change.** `drone-swarm-project/src/config.ts:52` and `mcp-swarm/src/index.ts:45` both default to `http://127.0.0.1:8080`.
7. Add a timeout to the beacon-to-coordinator HTTP client. **DONE.** `DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS` (15 s) is wired into the coordinator client and the outbox flusher (ADR 313 groundwork; ADR 256's per-call timeout composes).
8. Pin the coordinator certificate on the beacon reverse-channel WebSocket. **DONE (ADR 313; rewritten by ADR 316).** The false "verified elsewhere" comment is gone; the reverse channel pins the coordinator — first `pinWsUpgrade`, now `ca: <coordinator PEM>` + a no-op `checkServerIdentity`.
9. Document or fix the beacon WebSocket local-only rule. **DONE (ADR 175).** `drone-beacon/src/ws-server.ts:13-33` accepts loopback, RFC1918, and link-local addresses, with `::ffff:` stripping; `drone-beacon/test/ws-server.test.ts` pins it.
10. Fix the beacon identity on first run. **DONE (ADR 314).** `resolveBeaconId` resolves `--id` > the id stored in `beacon-identity.json` > a fresh `beacon-<uuid>`; the keypair no longer churns. The SAN is unchanged (pinning ignores it).

---

## Workstream 6 — Bootstrap overhaul (COMPLETE, 2026-12-06)

Done on branch `feat/bootstrap-plugin-overhaul` as plan-bootstrap-kb-and-playbooks (ADR 294). `first-run.tsx` is unchanged. The bootstrap plugin is a knowledge base plus setup playbooks, reached through the `bootstrap__list` and `bootstrap__read` tools and a `# Bootstrap` header prompt fragment. The plugin stays opt-in (`--plugin bootstrap`).

Delivered:

- Knowledge base: 9 reference items, 7 playbooks, and 2 templates under `drone-agent/src/plugins/bootstrap/content/`, listed in one `manifest.json` (18 items; a test asserts the count).
- Two tools: `bootstrap__list` and `bootstrap__read`, plus the `# Bootstrap` fragment that hides the templates.
- The `cron` plugin: marker-keyed, idempotent entries. `readCrontab`, `hasEntry`, `ensureEntry` (replace, never append), `removeEntry`. Offers the `DroneCronCapability`. Tools `cron__list`, `cron__ensure`, `cron__remove`. Crontab only.
- `config__merge` on the config plugin, for the coordinator `sessionEnd` trigger.
- Memory ingest fully decomposed into the `memory-ingest` playbook (general tools only; no installer tool).

Removed: `bootstrap__analyze` + project-detect.ts; swarm-memory.ts + swarm-memory-scripts.ts; the `bootstrap__project` / `bootstrap__user` / `bootstrap__swarm-memory` workflows; their test.

---

## Workstream 7 — In-scope roadmap items

1. (DONE 2026-12-08) Item 3.8 — HTTPS default. Fixed with Workstream 5 items 1–3 (ADR 302). New defaults: the coordinator serves HTTPS on 3456; the beacon dials HTTPS on 3456; `--no-coordinator-https` opts out.
2. (RESOLVED 2026-12-06) Item 5.6 — general swarm setup. The playbook model replaces this item (`content/playbooks/multi-agent-swarm.md`). See Workstream 6.
3. (DONE 2026-12-08) Item 5.8 — pre-mount check-in. The policy is the new `defaultMounted` tool flag (ADR 301): `subagent__return` is the only default-mounted tool. The engine mounts it at start (`mountDefaultMountedTools`), it is always visible, and the persona sweep skips it.

---

## Workstream 8 — TLS trust chain / Swarm CA ✅ MERGED (2026-12-10, `1415996a`, #178)

Landed as one commit, `1415996a` ("Swarm CA node identity + `ca`-based TLS pinning (ADR 316/317) (#178)") on `rc/beta-1` and `origin/rc/beta-1`. Developed on `feat/swarm-ca` (stacked on `feat/tls-pinning-via-ca`) plus the ADR 317 follow-up `feat/extension-cert-renewal` (extension renewal loop); those branches are now leftovers, each carrying only memory/doc commits ahead of `rc/beta-1`. Ingested into the project wiki as ADRs 316 and 317.

- **ADR 316** — client TLS pinning via `ca`: every client-side `rejectUnauthorized: false` removed (agent→beacon, beacon→coordinator, extension→coordinator; HTTP and WS); the 4-word verification phrase flow retired; supersedes ADRs 117/119/121/122.
- **ADR 317** — Swarm CA node identity: a coordinator-held Ed25519 CA issues short-lived (24 h default, `ca.clientCertTtlHours`) client certs over each node's existing Ed25519 identity key; identity-signed renewal through the mTLS-exempt `POST /api/beacons/trust/issue`; node resolution is pubkey-primary via `getBeaconTrustByPublicKey` (the `tls_fingerprint` fallback stays); redemption issues from an optional CSR; beacons — loopback included — enroll uniformly; extensions capture a cert at redemption and renew through the shared enrollment loop (the follow-up branch; no restart needed). Live E2E and the CA rotation drill (v2-first bundle, v1 grace) both proven.

**Remaining — the NEXT ACTION ITEM, in order:**

1. Delete `beacon_trust.tls_fingerprint` and flip the coordinator to CA-only enforcement (blocked on fleet-wide enrollment).
2. Session-scoped, RAM-only session keys (the Swarm CA endgame).
3. The coordinator manages its own beacon (stdio key confirmation).

**Confirmed clear (2026-12-21):** the CodeQL `js/disabling-certificate-validation` alerts. The CodeQL workflow (`.github/workflows/codeql.yml`) scans `rc/*` branches as well as `main`, so the merged result (`1415996a`) was scannable on the release branch. This item is CLOSED. The extension renewal loop is DONE and MERGED (2026-12-10, with `1415996a`) — it is no longer an open gap.

---

## Landed after the last update (2026-12-11 → 2026-12-14)

This memory was last updated 2026-12-10; the tree has moved on. All of the following are merged on `rc/beta-1` and in-tree at `0.1.1`.

- **ADR 318** — swarm coordinator-link warning + TUI alert bar (`c42a38ee`).
- **ADR 319** — gateway adapter-scoped scheduling (`d052bcd8`, #179).
- **ADR 320** — bootstrap content-truth gates (`71223a1b`); corrected the bootstrap KB/playbooks and README/docs against the code.
- **ADR 321** — gateway wake-up in-flight claim (`2e8fc5ab`, DRONE-GW-BUG-014).
- **ADR 322** — notepad ownership/pruning + observer room-chatter prompt tweaks (`4104a8fb`).
- **ADR 323** — gateway inactivity timeout + safe session restart (`defce47c`).
- **ADR 324** — gateway typing indicator + read receipt span the turn (`a70f0b5f`).
- **ADR 325** — swarm tool-injection ack chain (`c92cd48b`).
- **ADR 326** — gateway inbound image attachments (`b596f6de`, #181); one pending changeset `.changeset/gateway-inbound-image-attachments.md`.
- **0.1.1 bump** — all 12 workspace packages bumped from 0.1.0/1.0.0 to 0.1.1/1.0.1 via changesets (`504b061b`, 2026-12-11); **PUBLISHED to the `beta` dist-tag 2026-12-21** (all seven packages verified at `0.1.1`).

### Landed 2026-12-15 → 2026-12-21

- **ADR 327** — first-run API key persistence via an env file (`~/.drone-agent/env`, override `--env-file <path>`); the loader runs in `main()` before `loadAgentConfig`, so the `${VAR}` template in `config.json` resolves on the next launch. `6c87001c`/`6935c2a5`.
- **ADR 328** — MCP streamable-HTTP session recovery when the server answers 404 (`e5c4919b`).
- **ADR 329** — first-run cloud model discovery + in-process activation (`DroneConfigCapability.applyLive`, `DroneLlmCapability.getActiveModelFullId`; the config plugin now honours `--config-dir`). `1cf0e742`/`2ea36d07`/`d88bd680`.
- **ADR 330** — `bootstrap__enable_plugin` tool (enable a plugin in the running session; persist the dependency closure) + the engine's scoped hook catch-up (`resolvePluginEnableClosure`, per-plugin hook buckets). `fea7e3e7`.
- **ADR 331** — CodeQL `js/unvalidated-dynamic-method-call` guard on the extension node's `injectResult` drain. `de87d325`.
- **Nine unconsumed changesets** in `.changeset/` (bootstrap-enable-plugin-tool, first-run-cloud-model-discovery, first-run-env-file, gateway-inactivity-timeout-safe-restart, gateway-inbound-image-attachments, gateway-typing-indicator-read-receipt, gateway-wakeup-in-flight-claim, prompt-notepad-and-observer-guidance, swarm-tool-injection-ack) — the next release consumes them.

### Landed 2026-12-21 (the 0.1.2 cut)

- **ADR 332** — CA-only node identity, drop `beacon_trust.tls_fingerprint`, two-signal same-host auto-approve (`92ff0883`).
- **ADR 333** — RAM-only session keys, one-active-key displacement detection (`a27d1f16`).
- **ADR 334** — compaction summaries as user turns in a `<session-summary>` envelope (`0664dca0`/`dd36d1a2`).
- **0.1.2 cut** — all 12 workspace packages moved to `0.1.2` via changesets (`c1bc831f`, 2026-12-21); the 11 queued changesets were consumed. Two cut mechanics worth keeping: (a) `bootstrap-enable-plugin-tool` declared `drone-agent`/`drone-core` as `minor` (→ 0.2.0), which would have ended the 0.1.x lane — flipped to `patch` first (`59bf5447`); (b) `drone-common` and `drone-extension-ui-types` are leaf packages with no dependency cascade, so an explicit `patch` declaration (`workspace-version-alignment`) was added to move them onto the same line. `drone-coordinator-ui` and `drone-swarm` were reset from `1.0.1` to `0.1.1` first (`2307971a`); they are private and unpublished. **NOT published yet** (the seven publishable packages still serve `0.1.1` on `beta`).
- **Coordinator UI sidebar shows the real version** (`7b8f57e9`): the footer hardcoded `v1.0.0`; it now reads the coordinator package version from a `version` field added to `GET /health`, via one shared `useCoordinatorHealth` hook that the settings page also uses. Files: `drone-coordinator/src/version.ts`, `drone-coordinator/src/routes/health.ts`, `drone-coordinator-ui/src/components/sidebar-version.tsx`, `drone-coordinator-ui/src/hooks/use-coordinator-health.ts`.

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
- Publish the deferred packages: `drone-swarm-project`, `mcp-swarm`, `drone-swarm`, `drone-extension-ui-types`. (All four are still `private: true`; none is on npm. The `mcp-swarm@1.2.1` on npm belongs to an unrelated repo.)
- Publish the `0.1.2` cut (already in-tree; changeset queue empty). See the "Current position" TABLED list.
- **POST-1.0: adopt the MCP SDK v2 package `@modelcontextprotocol/client` and move the MCP client onto the SDK.** Today the MCP plugin hand-rolls its transport and uses only the SDK's `client/auth` module (ADR 296, pinned `@modelcontextprotocol/sdk@1.32.1`). Moving the whole client onto SDK v2 would replace the hand-rolled transport and the deferred-loading plumbing. Priority: post-1.0.
- **POST-1.0 / open question: CIMD (Client ID Metadata Documents).** CIMD needs a hosted HTTPS client-metadata document; drone-agent hosts none, so CIMD is not supported (ADR 296 limits). Keep the question open — adopting it needs an HTTPS-hosted metadata document.
- **AFTER 0.1.x: file/buffer references in tool parameters.** Let the model pass a file (or any buffer) as a _reference_ in place of an inline string in a tool parameter; the harness resolves it to bytes before dispatch, so the payload never enters the model's context or the token stream. Motivated by editing PR #176's ~46 KB body — the GitHub MCP `update_pull_request` tool takes the whole body inline, so a `curl` PATCH from a temp file was used instead — and by a correctness failure mode (bytes retyped through the token stream can arrive silently corrupt: the redmine-mcp-server 3,232-byte PNG case). Full research — prior-art table, the MCP `io.modelcontextprotocol/files` extension status, and design cautions — is in `idea-tool-parameter-file-references`. Deferred until the 0.1.x line is done; do not start before then.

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

_Last updated: 2026-12-21. Workstream 5 is COMPLETE and MERGED; Workstream 8 (TLS trust chain / Swarm CA, ADRs 316/317) MERGED as `1415996a` (#178) on 2026-12-10 — the `feat/swarm-ca`, `feat/tls-pinning-via-ca`, and `feat/extension-cert-renewal` branches are now leftovers. The tree is at `0.1.2` (all 12 packages, cut `c1bc831f`, 2026-12-21; ADRs 318–334 landed) but **`0.1.2` is NOT published** — the seven publishable packages still serve `0.1.1` on the `beta` dist-tag (verified 2026-12-21). `0.1.1` remains PUBLISHED. NEXT ACTION ITEM: the last remaining Workstream 8 item — the coordinator manages its own beacon (stdio key confirmation); the other two are DONE (ADR 332 dropped `beacon_trust.tls_fingerprint`; ADR 333 shipped RAM-only session keys). TABLED: WS1 item 13 (CI Trusted Publishing + `publishConfig.provenance`) and PUBLISHING the `0.1.2` cut. CLOSED: the CodeQL `js/disabling-certificate-validation` alerts are confirmed clear (the CodeQL workflow scans `rc/*`, not only `main`)._

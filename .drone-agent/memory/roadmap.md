---
key: roadmap
tags:
  - roadmap
  - beta
  - release
  - packaging
  - npm
created: 2026-06-24T01:49:32.293Z
updated: 2026-12-08T22:49:24.381Z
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

## Workstream 1 — Packaging and publish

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

---

## Workstream 2 — Coordinator UI bundle

The `drone-coordinator` package serves the `drone-coordinator-ui` web app. Today the coordinator reads the UI build output from a sibling path. A published coordinator package cannot find it. The UI package stays unpublished.

Action items:

1. Add a build step that copies `drone-coordinator-ui/dist` into `drone-coordinator/dist/ui`.
2. Add a first branch to `resolveUiDistPath()` in `drone-coordinator/src/index.ts` (line 326). The branch must check `path.join(__dirname, 'ui')`.
3. Remove the `drone-coordinator-ui` dependency from `drone-coordinator/package.json`.
4. Add `dist/ui` to the `files` allowlist of `drone-coordinator`.
5. Fix the Docker runtime stage. The stage copies a dangling symlink. It has no UI assets.

---

## Workstream 3 — Coordinator UI cleanup (Tier 1)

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

---

## Workstream 4 — TUI feedback fixes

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

---

## Workstream 5 — Networking edge cases

Action items, in order of likelihood. **Items 1, 2, and 3 are DONE** (2026-12-08, ADR 302, plan `plan-ws7-https-defaults-and-premount`): the beacon dials the coordinator over HTTPS on port 3456 by default, a shared constant (`drone-swarm-common/src/coordinator-defaults.ts`) holds both defaults so they cannot drift, and the `useHttps` config key is deleted. Items 4, 5, 7, 8, and 10 stay open for a follow-up plan; item 6 is confirmed as designed; item 9 is done (ADR 175).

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

---

## Workstream 7 — In-scope roadmap items

1. (DONE 2026-12-08) Item 3.8 — HTTPS default. Fixed with Workstream 5 items 1 and 2 (ADR 302). New defaults: the coordinator serves HTTPS on 3456; the beacon dials HTTPS on 3456; `--no-coordinator-https` opts out.
2. Item 5.6 — general swarm setup. The playbook model replaces this item. See Workstream 6.
3. (DONE 2026-12-08) Item 5.8 — pre-mount check-in. The policy is the new `defaultMounted` tool flag (ADR 301): `subagent__return` is the only default-mounted tool. The engine mounts it at start, it is always visible, and the persona sweep skips it.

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

---

## Validation

Before the beta release, all items must pass:

1. LSP reports no errors.
2. `pnpm run lint` passes with no errors.
3. `pnpm -r run build` passes with no errors.
4. `pnpm run test` passes.
5. A test install of each published package succeeds from the registry.
6. The command `npx drone-agent` starts the agent.
7. The coordinator serves the web UI from the published package.

---

_Last updated: 2026-12-05. Rewritten from the phase roadmap. Completed phases removed. Purpose changed to the first-beta blocker map. Open roadmap items expanded into action items. Sources: read-only audits of packaging, coordinator UI, networking, and the bootstrap plugin, plus a planning session with the user._
_Last updated: 2026-12-05. Rewritten from the phase roadmap. Completed phases removed. Purpose changed to the first-beta blocker map. Open roadmap items expanded into action items. Sources: read-only audits of packaging, coordinator UI, networking, and the bootstrap plugin, plus a planning session with the user._

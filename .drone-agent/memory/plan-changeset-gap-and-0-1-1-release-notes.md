---
key: plan-changeset-gap-and-0-1-1-release-notes
tags:
  - plan
  - changesets
  - release
  - changelog
  - drone-agent
  - drone-gateway
  - drone-swarm-common
  - 0-1-1
  - documentation
created: 2026-12-18T17:16:22.280Z
updated: 2026-12-18T17:25:24.508Z
---

# Plan: correct the 0.1.1 release notes and add the five missing changeset files

## Summary

This task changes documentation only. It has two parts.

**Part 1** corrects the release notes for version 0.1.1. Version 0.1.1 is in the source tree. It is not published. Its release notes say that 0.1.1 has no runtime changes. That statement is false. The release also removes two public exports and never says so. We correct the notes before the publish.

**Part 2** adds five changeset files. These files describe five changes that landed after the 0.1.1 version bump (ADRs 321–325). The changeset tool needs these files to describe the next release. It also corrects one existing changeset file that declares too few packages.

## Why

The project publishes 0.1.x versions as pre-release builds. The user installs them on a clean machine to test the first-use experience. The release notes must not make false claims. The next release must also have a complete change list.

We do not enforce semver rules until 0.2.x. So the breaking removal is **documented**, not semver-signalled. All new changeset files use `patch`.

## Scope

In scope:

- Eight `CHANGELOG.md` files (the 0.1.1 entry).
- Five new files under `.changeset/`.
- One correction to an existing changeset file (`.changeset/gateway-inbound-image-attachments.md`).

Out of scope:

- No source-code change.
- No version bump. Do not run `changeset version`.
- No publish. Do not run `pnpm publish`.
- Do not change the 0.1.0 entry in any file.

## Facts (measured against the tree on `rc/beta-1`, 2026-12-14)

| Fact                          | Value                                                                                                                                      |
| ----------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| Published version on npm      | `0.1.0` only, `beta` dist-tag                                                                                                              |
| In-tree version               | `0.1.1` (bump commit `504b061b`, 2026-12-11)                                                                                               |
| The 0.1.1 version bump commit | `504b061b`                                                                                                                                 |
| The Swarm CA merge (removal)  | `1415996a` (PR #178, 2026-12-10) — **before** the bump, so it is inside 0.1.1                                                              |
| Removed public exports        | Exactly two, both `drone-swarm-common`: `generateVerificationCode`, `buildCheckServerIdentity`                                             |
| Not removed                   | `createCoordinatorFetch` (still exported at `coordinator-fetch.ts:108`); `pinWsUpgrade` and `UpgradeResponse` were never exported at 0.1.0 |
| The false claim               | `No runtime behaviour changes: this release is documentation, content, and tests.` — two leading spaces, in 8 files                        |
| Changesets 0.x bump rule      | No special case: `patch`→`0.1.2`, `minor`→`0.2.0`, `major`→`1.0.0`                                                                         |

The eight files are: `drone-agent`, `drone-beacon`, `drone-common`, `drone-coordinator`, `drone-core`, `drone-extension-ui-types`, `drone-gateway`, `drone-swarm-common`.

The 0.1.1 entry in each file is found between the `## 0.1.1` heading and the `## 0.1.0` heading.

## Part 1 — Correct the 0.1.1 release notes

### Step 1: Delete the false sentence in all eight files

For each of the eight `CHANGELOG.md` files, find this exact line (it has two leading spaces):

```
  No runtime behaviour changes: this release is documentation, content, and tests.
```

Delete the line. Do not add a replacement in this step.

Verify: `grep -rn "No runtime behaviour changes" */CHANGELOG.md` prints nothing.

### Step 2: Correct `drone-swarm-common/CHANGELOG.md` (the breaking removal)

Add a new bullet at the top of the `### Patch Changes` list, above the `Release 0.1.1 —` bullet. Use this exact text:

- **BREAKING:** removed the public exports `generateVerificationCode` (from `src/verification.ts`) and `buildCheckServerIdentity` (from `src/coordinator-fetch.ts`). The `ca`-based TLS pinning and the Swarm CA node identity (ADRs 316/317, PR #178) replaced the 4-word verification-phrase flow. An import of either symbol from `drone-swarm-common` no longer resolves. No file in this repository used either symbol.
  This release also contains runtime changes. The same work added `createPinnedFetch`, `ca.ts`, `client-cert.ts`, and `client-cert-enrollment.ts`. It added the coordinator defaults `DEFAULT_COORDINATOR_PORT`, `DEFAULT_COORDINATOR_USE_HTTPS`, and `DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS`. `derivePersonaMetadata` now uses the shared persona-frontmatter parser (BUG-008).

### Step 3: Add the runtime-change bullet to the other seven files

Add a bullet at the top of the `### Patch Changes` list in each file. Use the text below. Keep the existing `Release 0.1.1 —` bullet and its ADR 320 content.

`drone-agent/CHANGELOG.md`:

- Runtime changes: the WS5 beacon TLS work (pinned fetch, the `ws` library, the beacon trust store, the `--beacon-https`/`--beacon-cert-path` flags, and the `swarm.beaconCertPath` key); the HTTPS/port default unification and the `subagent__return` pre-mount (ADR 302); `--help` (ADR 299); memory read from disk (ADR 304); the tool-result size guard (ADR 310); persona-frontmatter refusal (BUG-008); the coordinator-link alert bar (ADR 318); and the herdr resume flags.

`drone-beacon/CHANGELOG.md`:

- Runtime changes: a stable beacon identity across restarts, beacon scheme awareness, and the reverse-channel WebSocket certificate pin (WS5); client certificate enrollment for the Swarm CA (ADR 317); and persona-frontmatter refusal (BUG-008).

`drone-common/CHANGELOG.md`:

- Runtime changes: a shared persona-frontmatter parser, used by every persona reader (BUG-008), and the CodeQL polynomial-regex fixes (ADR 312).

`drone-coordinator/CHANGELOG.md`:

- Runtime changes: Swarm CA node identity and the `POST /api/beacons/trust/issue` endpoint (ADR 317); persona-frontmatter refusal (BUG-008); and the coordinator-admin seed fix.

`drone-core/CHANGELOG.md`:

- Runtime changes: the `swarm.beaconCertPath` key; the streaming-delta fix for the coordinator chat feed; executable resolution from standard install directories; the `--help` support; and the tool-result size-guard types (ADR 310).

`drone-gateway/CHANGELOG.md`:

- Runtime changes: adapter-scoped scheduling and state keys (ADR 319); the shared-room-id spawn race and conversation-name fixes (BUG-010/BUG-011); the extension injection fixes; executable resolution; the bot-loop circuit breaker (BUG-007); the swarm-console list paging (BUG-006); and the dispatch-error containment and inject-error mapping fixes.

`drone-extension-ui-types/CHANGELOG.md`:

- No runtime changes. This package received a version bump only.

Note for the implementer: place each bullet directly under `### Patch Changes`, above the existing first bullet.

## Part 2 — Add the five changeset files

Create each file under `.changeset/`. The frontmatter declares every package that the commit changed in a non-test way. Confirm the packages with `git show --stat <commit>` before you write the file.

### Step 4: `.changeset/gateway-wakeup-in-flight-claim.md`

```
---
'drone-gateway': patch
---

drone-gateway: the Wake Tick can no longer fire one wake-up row more than once. `fireDue` claims a row before it runs the wake, and it skips a row that is already claimed. The claim is an in-memory set for each adapter. `remove` clears the claim. `fireDue` catches a throw, logs it, and continues. (ADR 321, DRONE-GW-BUG-014).
```

Source commit: `2e8fc5ab`.

### Step 5: `.changeset/prompt-notepad-and-observer-guidance.md`

```
---
'drone-agent': patch
'drone-gateway': patch
---

drone-agent: the notepad prompt fragment and the `notepad__manage` tool description now state that the notepad belongs to the agent, and that the agent can clear or remove information that is no longer relevant. drone-gateway: the observer instruction now tells a silent observer that most room chatter is not addressed to it, that it must not perform an unassigned task, and that the turn is better spent on a core task. (ADR 322).
```

Source commit: `4104a8fb`.

### Step 6: `.changeset/gateway-inactivity-timeout-safe-restart.md`

```
---
'drone-gateway': patch
---

drone-gateway: the idle timer is now an inactivity timer. It resets on any activity and on any message, and it fires only after total silence. A hard cap (`TURN_HARD_CAP_MS`, 3600000 ms) bounds one turn. The config key `idleTimeoutMs` (default 300000, `0` disables) controls the timer. A new `onActivity` seam reports activity. `killSession` is preemptive and off the tail, and each session delete is identity-guarded. A restart notice posts where a reply of that round would post. (ADR 323).
```

Source commit: `defce47c`.

### Step 7: `.changeset/gateway-typing-indicator-read-receipt.md`

```
---
'drone-gateway': patch
---

drone-gateway: the typing indicator and the read receipt now span the whole turn. The `ServiceAdapter` interface gains optional `setTyping` and `sendReadReceipt` methods. The engine calls `beginProcessing` at turn start and `endProcessing` at turn end. Typing is ref-counted for each adapter and conversation, and it refreshes every 15 s inside the Matrix expiry. An injected message does not start a turn, so it does not set the typing state. (ADR 324).
```

Source commit: `a70f0b5f`.

### Step 8: `.changeset/swarm-tool-injection-ack.md`

```
---
'drone-core': patch
'drone-agent': patch
'drone-beacon': patch
'drone-coordinator': patch
'drone-swarm-common': patch
'drone-gateway': patch
---

A tools injection now confirms end to end. drone-core: `DroneSwarmCapability` gains `sendWsFrame`, the outbound partner of `registerWsHandler`. drone-agent: the extensions plugin sends an `injectionAck` after it registers the tools. drone-beacon: the beacon waits for the ack before it relays, and it answers 200 (applied) or 202 (not applied), never a 5xx. drone-coordinator: the coordinator awaits the beacon and reports the result to the node. drone-swarm-common: `injectTools` returns `Promise<{applied}>` with an 8 s timeout. drone-gateway: the gateway registers a session only inside the confirmation callback. A new session no longer waits the full ~5 s readiness timeout. (ADR 325).
```

Source commit: `c92cd48b`. Confirm the six packages with `git show --stat c92cd48b`.

### Step 9: Correct `.changeset/gateway-inbound-image-attachments.md`

The current file declares only `'drone-gateway': patch`. Commit `b596f6de` also changes `drone-agent` (`src/runtime/conversation-service.ts`, `src/interactive.ts`, `src/tui/types.ts`) and `drone-core` (`src/plugin-system.ts`). Replace the frontmatter with:

```
---
'drone-gateway': patch
'drone-agent': patch
'drone-core': patch
---
```

Keep the existing body text. Confirm the package list with `git show --stat b596f6de`. If a package's only change is a test file, do not declare it.

## Validation

Run these checks. All must pass.

1. LSP reports no errors.
2. `pnpm run lint` passes with zero errors.
3. `pnpm -r run build` passes with zero errors.
4. `pnpm run test` passes (the fast suite).
5. `tsc -p tsconfig.test.json` passes.
6. `node_modules/.bin/changeset status` lists these packages: `drone-gateway`, `drone-agent`, `drone-core`, `drone-beacon`, `drone-coordinator`, `drone-swarm-common`. Every entry is `patch`.
7. `grep -rn "No runtime behaviour changes" */CHANGELOG.md` prints nothing.
8. `grep -n "generateVerificationCode\|buildCheckServerIdentity" drone-swarm-common/CHANGELOG.md` prints both names.
9. Each of the eight `CHANGELOG.md` files still has its `## 0.1.1` heading.
10. `git diff --stat` shows changes to `CHANGELOG.md` files and `.changeset/*.md` files only. No `.ts` file changed.

## Related work (not part of this plan)

- The swarm wiki page `drone-agent-changeset-gap-2026-12-14` states that four symbols were removed. The correct number is two (`pinWsUpgrade` and `UpgradeResponse` were never exported; `createCoordinatorFetch` still exists). Correct that page in a later wiki-maintenance pass.
- The version bump and the publish are separate later steps.
- The `roadmap.md` project memory was already corrected earlier in the same session (WS5/WS8 marked MERGED, ADRs 318–326 added) and is left uncommitted.

## Execution summary (2026-12-18, code persona)

Executed in full. All 10 validation criteria pass. No source-code change; only `*.md` files changed.

Part 1:
- Step 1: deleted the false sentence `  No runtime behaviour changes: this release is documentation, content, and tests.` from all 8 `CHANGELOG.md` files (1 line each). `grep` now prints nothing.
- Step 2: added the `**BREAKING:**` bullet (two removed exports) plus the runtime-change note to `drone-swarm-common/CHANGELOG.md`.
- Step 3: added the runtime-change bullet to the other 7 files. `drone-extension-ui-types` got `- No runtime changes. This package received a version bump only.`

Part 2:
- Steps 4–8: created the 5 new `.changeset/*.md` files (ADRs 321–325). Package lists were confirmed with `git show --name-only` per commit before writing.
- Step 9: corrected `.changeset/gateway-inbound-image-attachments.md` to declare `drone-gateway`, `drone-agent`, `drone-core`.

Finding on Step 9: `git show --name-only b596f6de` also lists `drone-beacon/src/ws-server.ts`, `drone-coordinator/src/beacon-ws.ts`, and `drone-swarm-common/src/extension-server.ts`. Inspected those diffs: they are cosmetic Prettier reformats only (union-type line-wrapping / a wrapped `logger.warn`), no semantic change. The commit message itself calls them "a repo-wide Prettier normalization pass". So the plan's 3-package list is correct; the three extra files are not declared.

Validation results:
1. LSP: clean.
2. `pnpm run lint`: pass (exit 0, all files unchanged).
3. `pnpm -r run build`: pass (exit 0).
4. `pnpm run test`: pass — 417 files / 5313 tests passed, 5 files / 19 tests skipped.
5. `tsc -p tsconfig.test.json`: pass (exit 0).
6. `changeset status`: lists all 6 expected packages, all `patch` (drone-agent, drone-beacon, drone-coordinator, drone-core, drone-gateway, drone-swarm-common). Also lists `drone-swarm`, `drone-swarm-project`, `mcp-swarm` — these have no changeset file against them; they are dependency-propagation bumps (`drone-swarm` 1.0.1 → 1.0.2, others 0.1.1 → 0.1.2). Expected, not a defect.
7–10: pass (false-claim grep empty; both removed symbol names present; all 8 `## 0.1.1` headings present; `git status` shows only `CHANGELOG.md` and `.changeset/*.md` changes).

Out-of-scope follow-up (unchanged): the swarm wiki page `drone-agent-changeset-gap-2026-12-14` still says four symbols were removed; the correct number is two. Fix in a later wiki-maintenance pass.
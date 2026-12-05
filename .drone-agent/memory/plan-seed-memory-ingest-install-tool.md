---
key: plan-seed-memory-ingest-install-tool
tags:
  - plan-seed
  - beta
  - bootstrap
  - memory-ingest
  - cron
created: 2026-12-05T19:06:04.339Z
updated: 2026-12-05T19:06:04.339Z
---

# Plan Seed: Memory-Ingest Install Tool

## Status

SEED. Not ready for hand-off. The decomposition needs a final decision. One live bug needs a fix.

## Goal

Replace the `bootstrap__swarm-memory` workflow with a small install tool. The tool sets up the session-end memory-ingest pipeline. It uses general tools for the deterministic parts.

## Why

The current workflow is about 1,100 lines. It writes two bash scripts, installs a cron entry, merges a config trigger, restarts the servers, and runs a smoke test. The user wants a playbook for the narrative and a small tool for the deterministic parts.

## What stays

The two bash script templates. They are the only memory-ingest-specific parts. They are in `drone-agent/src/plugins/bootstrap/swarm-memory-scripts.ts`.

## The decomposition

The install tool must use general tools for each step:

| Step                           | General tool                            |
| ------------------------------ | --------------------------------------- |
| Write the hook script          | `file__write`                           |
| Write the catch-up script      | `file__write`                           |
| Install the cron entry         | the `cron` plugin                       |
| Merge the `sessionEnd` trigger | `mergeConfig` from `drone-swarm-common` |
| Restart the server             | the agent, with `exec`                  |

## The tool

Name: `bootstrap__install-memory-ingest`. It stays in the bootstrap plugin.

The tool does the orchestration only. Each step calls a general tool.

## The cron bug

The current `installCronEntry` (`drone-agent/src/plugins/bootstrap/swarm-memory.ts:471`) appends the cron line without a check. A second run adds a duplicate.

The new `cron` plugin fixes this. See `plan-cron-plugin`.

## The stale URL bug (LIVE)

The generated scripts hardcode `coordinatorUrl` into `COORDINATOR_URL` (`swarm-memory-scripts.ts:42` and `:161`).

The wiki page `swarm-memory-pipeline` (corrected 2026-10-26) records that the coordinator URL is now the env var `DRONE_COORDINATOR_WEB_URL`. The web port moved off loopback.

No code in `drone-agent/src` reads `DRONE_COORDINATOR_WEB_URL`. Confirm this before the fix.

**Action:** verify the current correct variable name. Change the script templates to use it. Add a test.

## Open questions

1. Does the install tool run the smoke test, or does the playbook tell the agent to run it?
2. Does the tool keep the ask-first confirmation before each change, or does the playbook handle the confirmations?
3. The exact `DRONE_COORDINATOR_WEB_URL` fix. Verify against the beacon and coordinator code.
4. Does `restartServer` stay as helper code, or does the agent do the restart through `exec`?

## Related

- The `roadmap` memory, Workstream 6, item 6.
- `plan-cron-plugin`.
- `plan-seed-bootstrap-kb-and-playbooks`.
- Wiki page `swarm-memory-pipeline`.

---

key: plan-seed-memory-ingest-install-tool
tags:

- plan-seed
- beta
- bootstrap
- memory-ingest
- cron
  created: 2026-12-05T19:06:04.339Z
  updated: 2026-12-05T19:06:04.339Z

---

# Plan Seed: Memory-Ingest Install Tool

## Status

SEED. Not ready for hand-off. The decomposition needs a final decision. One live bug needs a fix.

## Goal

Replace the `bootstrap__swarm-memory` workflow with a small install tool. The tool sets up the session-end memory-ingest pipeline. It uses general tools for the deterministic parts.

## Why

The current workflow is about 1,100 lines. It writes two bash scripts, installs a cron entry, merges a config trigger, restarts the servers, and runs a smoke test. The user wants a playbook for the narrative and a small tool for the deterministic parts.

## What stays

The two bash script templates. They are the only memory-ingest-specific parts. They are in `drone-agent/src/plugins/bootstrap/swarm-memory-scripts.ts`.

## The decomposition

The install tool must use general tools for each step:

| Step                           | General tool                            |
| ------------------------------ | --------------------------------------- |
| Write the hook script          | `file__write`                           |
| Write the catch-up script      | `file__write`                           |
| Install the cron entry         | the `cron` plugin                       |
| Merge the `sessionEnd` trigger | `mergeConfig` from `drone-swarm-common` |
| Restart the server             | the agent, with `exec`                  |

## The tool

Name: `bootstrap__install-memory-ingest`. It stays in the bootstrap plugin.

The tool does the orchestration only. Each step calls a general tool.

## The cron bug

The current `installCronEntry` (`drone-agent/src/plugins/bootstrap/swarm-memory.ts:471`) appends the cron line without a check. A second run adds a duplicate.

The new `cron` plugin fixes this. See `plan-cron-plugin`.

## The stale URL bug (LIVE)

The generated scripts hardcode `coordinatorUrl` into `COORDINATOR_URL` (`swarm-memory-scripts.ts:42` and `:161`).

The wiki page `swarm-memory-pipeline` (corrected 2026-10-26) records that the coordinator URL is now the env var `DRONE_COORDINATOR_WEB_URL`. The web port moved off loopback.

No code in `drone-agent/src` reads `DRONE_COORDINATOR_WEB_URL`. Confirm this before the fix.

**Action:** verify the current correct variable name. Change the script templates to use it. Add a test.

## Open questions

1. Does the install tool run the smoke test, or does the playbook tell the agent to run it?
2. Does the tool keep the ask-first confirmation before each change, or does the playbook handle the confirmations?
3. The exact `DRONE_COORDINATOR_WEB_URL` fix. Verify against the beacon and coordinator code.
4. Does `restartServer` stay as helper code, or does the agent do the restart through `exec`?

## Related

- The `roadmap` memory, Workstream 6, item 6.
- `plan-cron-plugin`.
- `plan-seed-bootstrap-kb-and-playbooks`.
- Wiki page `swarm-memory-pipeline`.

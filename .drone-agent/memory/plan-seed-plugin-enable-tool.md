---
key: plan-seed-plugin-enable-tool
tags:
  - plan-seed
  - plugin-system
  - plugin-engine
  - agent-access
  - bootstrap
  - beta
created: 2026-12-11T19:42:06.636Z
updated: 2026-12-11T19:42:06.636Z
---

# Plan Seed: A Tool to Enable a Plugin

## Status

SEED. Not ready for hand-off. It needs a design decision on the tool's contract.

The operator has said that this capability should exist, but it is not needed now. Do not build it as part of `plan-bootstrap-content-truth-fixes`. That plan corrects the content so that it stops claiming this tool exists.

## Goal

Give the agent a way to turn a plugin on inside the running session.

## Why

The engine has `enablePlugin`. No tool and no slash command exposes it. A user who asks the agent to "turn on the git plugin" gets a config write at best, and the sentence in the old content ("the agent calls the engine's `enablePlugin`") was false.

Three separate users of this capability are visible today:

1. **The bootstrap plugin.** Its `knowledge/plugins.md` used to tell the agent to enable a plugin mid-session. That claim is being removed. When this tool exists, the claim becomes true again.
2. **The `/plugins` slash command.** It lists plugins and their state. It cannot change one. A user must exit and restart with a flag.
3. **The bootstrap plugin's own discovery problem.** `bootstrap` is opt-in and therefore invisible to an agent that does not know it exists. A tool that can list and enable a plugin makes the knowledge base reachable without the user knowing the flag name.

## What exists in the engine

`doEnablePlugin` runs at `drone-agent/src/runtime/plugin-engine.ts:681-712`:

1. Unknown plugin id → returns `false`.
2. Already enabled → returns `true` (idempotent).
3. A non-optional dependency is not enabled → **throws** `Cannot enable plugin <id>: requires dependency <dep> which is not enabled`.
4. Else: add the id to `enabledPluginIds`, call `registerPlugin(plugin)`, log `[tools:enable-plugin] <id>`, then run **every** `onPluginsLoaded` and `onSessionStart` hook.

`enablePlugin` is exposed at three places: the engine type (`:81`), the workflow context (`:771`), and the engine object (`:1356`).

`listPlugins()` returns `DronePluginStatus[]` with `{ id, name, enabled, required, defaultEnabled }` (`:816-824`). It is also on `DronePluginRegistration.listPlugins`, so a plugin can read it.

Registration is safe after `initialize()`. Tools, fragments, help and capabilities are live maps read lazily. See the wiki page `drone-agent-plugin-engine-registration-lifecycle`.

## The hard problems this plan must solve

These are the decisions the operator must make. Each one has a consequence that is easy to get wrong.

### D1 — Tools register unmounted

Under ADR 105 every tool registers **unmounted** by default. Only `runtime__*` start mounted. So an enabled plugin's tools are registered but not callable. The agent would enable `git` and still see no `git__*` tools. The tool must also mount them, or the engine must change its default. My recommendation: the enable tool mounts the new plugin's tools, and says which tools it mounted in its result.

### D2 — Dependency chains

`swarm` requires `persona`; `persona` requires nothing; `skills` depends on optional plugins. Today `enablePlugin('swarm')` throws. Options:

- **(A)** Refuse and report the missing dependency, letting the agent call the tool again for each plugin. Simple, explicit, and the agent can loop.
- **(B)** Walk the dependency graph and enable the required closure in order. One call, no loop. The result must list every plugin it turned on.

My recommendation: **B**, with the enabled list in the result. The dependency data is already in `metadata.dependencies`, and the ordering logic already exists in `sortPluginsByDependencies`. Reusing it is cheaper than making every caller rediscover the order.

### D3 — Hook re-entrancy

`doEnablePlugin` re-runs `onPluginsLoaded` and `onSessionStart` for **every** registered plugin, not just the new one. A plugin whose hook is not idempotent runs its startup work twice. Options:

- **(A)** Keep the current behaviour and require every plugin hook to be idempotent. Document the requirement and audit the existing hooks.
- **(B)** Change the engine to pass the newly enabled plugin id to the hooks, so a hook can decide whether to act.
- **(C)** Run no catch-up hooks, and accept that the new plugin misses its startup work.

My recommendation: **B**. It is a small signature change to a contract the engine already owns, and option A is a rule that nothing enforces. This option touches `DronePluginRegistration.hooks`, so it must sweep every hook implementer — use LSP find-references, then grep as a cross-check.

### D4 — Persistence

Does the tool write `enabledPlugins.<id>` to a config file, or only change the running session? Options:

- **(A)** Session only. The user loses the plugin at the next start and asks again.
- **(B)** Session only by default, with an explicit `persist: true` argument that also calls the same code path as `config__set`.
- **(C)** Always persist.

My recommendation: **B**. The agent already has `config__set` for persistence, so the tool should offer it rather than duplicate the write logic. Reuse the config plugin's writer — do not write the file a second way.

### D5 — Where the tool lives

Three choices:

- **(A)** A new `plugins` plugin: `plugins__list`, `plugins__enable`, `plugins__disable`.
- **(B)** Add the tools to the existing `config` plugin, which is default-enabled and already owns `enabledPlugins` writes.
- **(C)** A `runtime__*` meta-tool, beside `runtime__mount_tool`.

My recommendation: **A**, but only if a list tool ships with it. `config` is about files, not the running engine. A `runtime__` meta-tool would be the only meta-tool that changes the plugin set, and it would be mounted on every session including headless subagents, which is a large blast radius. A dedicated plugin can default-off in subagents. Note also that a disabled-plugin problem is a discovery problem: the tool must exist on a session where `bootstrap` is off, so whichever plugin owns it must be default-enabled.

### D6 — Guardrails

Consider what must not happen:

- A subagent enabling plugins outside its assigned scope.
- The agent enabling `terminal`, `exec`, or a plugin that reaches the network without a person seeing it.
- A disable path that leaves registered tools behind. `unregisterPluginTools` exists (`:148`), but no `disablePlugin` does.

My recommendation: ship **enable only** in v1, with no disable. A half-built disable is worse than none. Also record the decision on whether `exec`-class plugins need confirmation, using the existing `requestElicitation` path.

## Rough shape

```ts
registration.registerTool({
  name: 'enable',
  description:
    'Enable one or more plugins in the running session. Reports every plugin ' +
    'it turned on, the tools it mounted, and any required dependency it also enabled.',
  inputSchema: {
    type: 'object',
    properties: {
      ids: { type: 'array', items: { type: 'string' } },
      persist: { type: 'boolean' },
    },
    required: ['ids'],
    additionalProperties: false,
  },
  execute: async input => {
    /* resolve the required closure, call engine.enablePlugin per id in order,
       mount the newly registered tools, optionally write enabledPlugins.<id> */
  },
});
```

## Gates to add

- **The tool is reachable on a default session.** A test that builds a default engine and asserts `plugins__enable` is mounted. This is the failure mode that the bootstrap content already suffers from.
- **A dependency chain enables in one call.** A test with `swarm` + `persona` present and `persona` off; one call enables both, in that order.
- **Unmounted tools become callable.** A test that enables `git`, then asserts a `git__*` tool is in `listMountedTools()`.
- **Hooks do not double-run.** A test plugin whose `onSessionStart` increments a counter; enable a second plugin and assert the first plugin's counter did not move.

## Related

- `plan-bootstrap-content-truth-fixes` — removes the false claim that this tool exists.
- `plan-seed-bootstrap-kb-expansions` — the knowledge base items. The `plugins.md` item points at this tool.
- `docs/agents/dynamic-plugin-enabling.md` — the contributor doc for `enablePlugin`.
- Wiki page `drone-agent-plugin-engine-registration-lifecycle` — the lifecycle facts above, with the caveat that its line numbers are approximate.
- ADR 105 — tools register unmounted by default.
- ADR 294 — why the bootstrap setup workflows were deleted.

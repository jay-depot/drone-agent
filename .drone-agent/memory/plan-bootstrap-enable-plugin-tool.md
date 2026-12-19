---
key: plan-bootstrap-enable-plugin-tool
tags:
  - plan
  - bootstrap
  - plugin-system
  - plugin-engine
  - enable-plugin
  - drone-core
  - drone-agent
  - beta
created: 2026-12-18T23:59:00.000Z
updated: 2026-12-19T00:58:47.344Z
---

# Plan: `bootstrap__enable_plugin` tool

Status: DONE (2026-12-18). Branch `rc/beta-1`. Written by persona `plan`. Executed by persona `code`. Commit `fea7e3e7`.

## Execution summary (2026-12-18)

All 10 steps executed. All 12 validation criteria pass.

**Delivered.** `bootstrap__enable_plugin` is live. It enables one or more
plugins in the running session, resolves the required dependency closure in one
call (dependency-first), and optionally persists the whole closure to
`enabledPlugins.<id>` (`persist`, `scope`). It does not mount tools; the result
carries the `runtime__mount_tool` reminder.

**Engine / core.** `drone-agent/src/runtime/plugin-engine.ts`: `HookBuckets`
gained an `OwnedHook` type; the two catch-up buckets hold `{ pluginId, fn }`;
`doEnablePlugin` and `doAddExternalPlugin` filter by plugin id; `runHooks`
unwraps the two owned buckets; `resolvePluginEnableClosureImpl` added (re-uses
`sortPluginsByDependencies`). `drone-core/src/plugin-system.ts`:
`DronePluginRegistration` gained `enablePlugin` and
`resolvePluginEnableClosure`.

**Tests.** 6 engine tests (hook isolation on enable + addExternalPlugin,
closure order, optional skip, unknown id, cycle) and 7 bootstrap-tool tests
(reachable, one-plugin enable, closure in one call, whole-closure persist,
no-persist, reminder, unknown id). The Step 2 bite check bit: reverting the
filter made the "only the new plugin's hooks" test fail with `a:loaded`/
`a:start` present. Full fast suite: 5368 passed / 19 skipped / 0 failed.

**Docs.** ADR 330; `docs/agents/dynamic-plugin-enabling.md`,
`docs/agents/bootstrap-plugin.md`, bootstrap content `knowledge/plugins.md`
(the false claim is removed); changeset for `drone-core` + `drone-agent`.

**Gaps found during execution (the plan under-specified two things):**

1. The canonical `DroneConfigCapability` in `drone-core/src/capabilities.ts`
   does NOT declare `setValue`; only the config plugin's LOCAL type does. The
   plan pointed at the canonical type. Fix: a structural type
   `ConfigPersistCapability` at the bootstrap call site (precedent:
   `llm/index.ts:1111`).
2. Adding two REQUIRED members to `DronePluginRegistration` broke 41 test mock
   registrations (TS2739/2345) plus 2 engine-object mocks in `helpers.ts`. The
   plan's "Files touched" did not scope this sweep. Fix: swept every mock
   (`enablePlugin: async () => false` + `resolvePluginEnableClosure: () => []`).

**Known limitation (as planned, not built):** after the hook fix, an
already-enabled plugin no longer refreshes on a new provider plugin (e.g. the
`skills` broker on a new skill provider). Recorded in ADR 330.

## Summary

Add a tool to the `bootstrap` plugin. The tool enables one or more plugins inside the **running** session. The tool can also save the choice to a config file.

Today no tool and no slash command can enable a plugin in the running session. The engine has `enablePlugin`, but only the engine object, the workflow context, and the engine type expose it. A plugin cannot reach it. So a user who asks the agent to "turn on the git plugin" gets a config write at best, and the plugin is on only after a restart.

The `bootstrap` plugin is the right home. It is the "I do not know what to turn on yet" entry point. It serves the setup flow only.

This plan also fixes a defect in `doEnablePlugin`. Today it re-runs **every** plugin's `onPluginsLoaded` and `onSessionStart` hooks, not only the new plugin's. A second run is unsafe for some plugins. The five unsafe cases are in the "Why the hook fix is needed" section.

## Decisions (all selections, explicit)

| Topic              | Decision                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Home               | The `bootstrap` plugin. Setup flow only. No new `plugins` plugin. Do not make `bootstrap` default-enabled.                                                                    |
| Mount              | The tool does NOT auto-mount tools. The result carries a reminder to mount the tools the agent needs.                                                                         |
| Dependency closure | One call enables the whole required chain, dependencies first. The result reports each plugin turned on.                                                                      |
| Hook catch-up      | The engine tags each hook with its owning plugin id. On enable, the engine runs only the new plugin's hooks.                                                                  |
| Closure ordering   | The engine gets a read primitive `resolvePluginEnableClosure(ids)`. Bootstrap iterates the result and calls `enablePlugin` per id. Do not copy the order rule into bootstrap. |
| Persist            | `persist?: boolean`, default `false`. `scope?: 'project' \| 'user'`, default `'project'`. Re-use the config capability `setValue`.                                            |
| Persist set        | Persist the WHOLE closure (requested ids plus required dependencies). See "Why persist the whole closure".                                                                    |
| Tool name          | `bootstrap__enable_plugin`.                                                                                                                                                   |
| Config dependency  | Declare `{ id: 'config', optional: true }` in the bootstrap metadata.                                                                                                         |

## Verified facts (this session, from the code)

- `doEnablePlugin` is at `drone-agent/src/runtime/plugin-engine.ts:681`. It adds the id to `enabledPluginIds`, calls `registerPlugin`, logs, then runs every `onPluginsLoaded` and every `onSessionStart` callback (`:705-710`). `doAddExternalPlugin` does the same (`:728-733`).
- Hook buckets are declared at `plugin-engine.ts:58` (`HookBuckets` type) and built by `createHookBuckets()` at `:321`. The push sites are `:919-920`.
- The host runs `onPluginsLoaded` then `onSessionStart` once at startup, after `initialize()` returns (`drone-agent/src/index.tsx`).
- `runHooks` is at `plugin-engine.ts:1359`. It handles `onShutdown` specially. Every other hook name goes through one generic loop that casts the bucket to `Array<(p?) => Promise<void>>`.
- `sortPluginsByDependencies` is at `plugin-engine.ts:402`. It takes `(plugins, enabledPluginIds, pluginMap)` and returns the enabled plugins in dependency-first order. It throws on a cycle and on a missing non-optional dependency. This is the ONE order rule. Re-use it.
- `listPluginStatuses` is at `plugin-engine.ts:816`. It returns `DronePluginStatus[]` with `{ id, name, enabled, required, defaultEnabled }`.
- `DronePluginRegistration` is at `drone-core/src/plugin-system.ts:165`. It does NOT have `enablePlugin` or `resolvePluginEnableClosure`.
- `DronePluginHooks` is at `drone-core/src/plugin-system.ts:111`. `onPluginsLoaded` and `onSessionStart` take zero arguments: `(callback: () => Promise<void>) => void`.
- `DronePluginStatus` is at `drone-core/src/plugin-system.ts:157`.
- The config plugin offers `DroneConfigCapability` (`drone-agent/src/plugins/config/index.ts:30`, `setValue` at `:41`, capability object at `:621`). The canonical type is `drone-core/src/capabilities.ts:153`, re-exported from `drone-core`. Precedent for `request`: `llm/index.ts:910`, `swarm/index.ts:410`, `swarm/heartbeat.ts:9`.
- The config plugin allow-lists `enabledPlugins.<id>` keys (`config/index.ts:132`). The tool `config__set` (`:505`) uses the same writer.
- `bootstrap/index.ts` registers `list` and `read`, and one header fragment. `defaultEnabled: false`. No `dependencies` are declared today.
- The bootstrap manifest holds 18 items (test `content-manifest.test.ts` asserts 18).
- Dependency chain: `swarm` requires `persona` + `config`. `persona` requires nothing non-optional. `extensions` requires `swarm`. So the deepest chain is depth 3.
- Existing tests: `plugin-engine.test.ts:800` describe block `enablePlugin`; the mid-session hook test is at `:929` (single plugin — it still passes after the change); `:1443` checks debug logging only.
- Highest ADR number is 329. The next free number is 330.

## Why the hook fix is needed (measured by a subagent audit)

A second `onPluginsLoaded` run is unsafe for these plugins:

| plugin             | hook            | effect of a second run                                                                                                |
| ------------------ | --------------- | --------------------------------------------------------------------------------------------------------------------- |
| `search`           | onPluginsLoaded | calls `registerPromptFragment` again. The engine throws `Prompt fragment already registered`. This aborts the enable. |
| `prompt-file`      | onPluginsLoaded | same — throws.                                                                                                        |
| `mcp` (default-on) | onPluginsLoaded | `connectServer` has no guard. The old client leaks on every enable.                                                   |
| `self-improvement` | onPluginsLoaded | appends a second recall enhancer.                                                                                     |
| `swarm`            | onSessionStart  | re-emits the one-shot `sessionStarted` event.                                                                         |

About 25 other hooks are log-only or reload-style, and are safe. But `mcp` is default-enabled. So its unsafe branch fires on every enable. And enabling `search` mid-session would make the enable itself throw.

## Known limitation (record, do not build)

After the hook fix, an already-enabled plugin no longer refreshes when a new provider plugin appears. Example: the `skills` broker does not re-scan when a new skill provider is enabled. No current setup flow needs this. The capabilities are read lazily. Record it in the ADR as a limitation and a possible follow-up.

## Why persist the whole closure

If the tool persists only the requested ids, the next start can fail. The engine's `sortPluginsByDependencies` throws when a non-optional dependency is not enabled. Example: persist `swarm` alone, and the next start fails because `persona` is off. So persist the whole closure. The result reports every id that was persisted.

## Steps

Each step is atomic and testable. Steps are listed in dependency order.

### Step 1 — Tag the two hooks with the owning plugin id (agent: coder)

File: `drone-agent/src/runtime/plugin-engine.ts`.

Change the `HookBuckets` type (`:58`). Change only `onPluginsLoaded` and `onSessionStart`. Leave the other buckets as they are.

```ts
type OwnedHook = { pluginId: string; fn: () => Promise<void> };

type HookBuckets = {
  onPluginsLoaded: Array<OwnedHook>;
  onSessionStart: Array<OwnedHook>;
  onBeforePrompt: Array<() => Promise<void>>;
  onAfterToolCall: Array<HookCallback>;
  onSessionClear: Array<(payload: DroneSessionClearPayload) => Promise<void>>;
  onSessionRecycle: Array<
    (payload: DroneSessionRecyclePayload) => Promise<void>
  >;
  onShutdown: Array<{ fn: () => Promise<void>; priority?: number }>;
};
```

At the push sites (`:919-920`), push an owned entry. `registerPlugin` knows `plugin.metadata.id`.

```ts
onPluginsLoaded: callback =>
  hookBuckets.onPluginsLoaded.push({ pluginId: plugin.metadata.id, fn: callback }),
onSessionStart: callback =>
  hookBuckets.onSessionStart.push({ pluginId: plugin.metadata.id, fn: callback }),
```

### Step 2 — Run only the new plugin's catch-up hooks (agent: coder)

Depends on Step 1.

File: `drone-agent/src/runtime/plugin-engine.ts`.

In `doEnablePlugin` (`:705-710`), filter by the enabled id.

```ts
for (const hook of hookBuckets.onPluginsLoaded) {
  if (hook.pluginId === pluginId) await hook.fn();
}
for (const hook of hookBuckets.onSessionStart) {
  if (hook.pluginId === pluginId) await hook.fn();
}
```

Do the same in `doAddExternalPlugin` (`:728-733`), with `plugin.metadata.id`.

Update `runHooks` (`:1359`). The generic loop now receives owned entries for these two names. Add a branch before the generic cast.

```ts
if (hookName === 'onPluginsLoaded' || hookName === 'onSessionStart') {
  const owned = hookBuckets[hookName] as OwnedHook[];
  for (const hook of owned) {
    await hook.fn();
  }
  return;
}
```

### Step 3 — Add the closure read primitive (agent: coder)

Depends on none. File: `drone-agent/src/runtime/plugin-engine.ts`.

Add a local function. Re-use `sortPluginsByDependencies` so the order rule stays in one place.

```ts
function resolvePluginEnableClosureImpl(ids: string[]): string[] {
  const closure = new Set<string>();
  const visit = (id: string): void => {
    if (closure.has(id)) return;
    const plugin = pluginMap.get(id);
    if (!plugin) {
      throw new Error(`Unknown plugin: ${id}`);
    }
    closure.add(id);
    for (const dep of plugin.metadata.dependencies ?? []) {
      if (!dep.optional) visit(dep.id);
    }
  };
  for (const id of ids) visit(id);
  const ordered = sortPluginsByDependencies(plugins, closure, pluginMap);
  return ordered.map(p => p.metadata.id);
}
```

`sortPluginsByDependencies` visits only ids in the set, and returns them dependency-first. It throws on a cycle and on a missing non-optional dependency. Propagate those errors.

### Step 4 — Extend the registration type (agent: coder)

Depends on Steps 1, 2, 3 (for the signatures).

File: `drone-core/src/plugin-system.ts`.

Add two members to `DronePluginRegistration` (`:165`).

```ts
/**
 * Enable a plugin in the running session. Returns `false` if the id is
 * unknown, `true` if enabled or already enabled. Throws if a required
 * dependency is not enabled.
 */
enablePlugin: (pluginId: string) => Promise<boolean>;
/**
 * Resolve the ids plus every required transitive dependency, dependency
 * first, de-duplicated. Throws on an unknown id, a cycle, or a missing
 * non-optional dependency.
 */
resolvePluginEnableClosure: (ids: string[]) => string[];
```

Add `resolvePluginEnableClosure: (ids: string[]) => string[];` to the engine type near `enablePlugin` (`plugin-engine.ts:81`).

### Step 5 — Wire the new members (agent: coder)

Depends on Steps 3, 4.

File: `drone-agent/src/runtime/plugin-engine.ts`.

In the registration object (near `:856` `listPlugins`), add:

```ts
enablePlugin: (pluginId: string) => doEnablePlugin(pluginId),
resolvePluginEnableClosure: (ids: string[]) =>
  resolvePluginEnableClosureImpl(ids),
```

In the returned engine object (near `:1356` `enablePlugin: doEnablePlugin`), add:

```ts
resolvePluginEnableClosure: resolvePluginEnableClosureImpl,
```

### Step 6 — Add the tool to the bootstrap plugin (agent: coder)

Depends on Steps 4, 5.

File: `drone-agent/src/plugins/bootstrap/index.ts`.

Add the config dependency to the metadata:

```ts
dependencies: [{ id: 'config', optional: true }],
```

Register the tool. Import `DroneConfigCapability` from `drone-core`.

```ts
registration.registerTool({
  name: 'enable_plugin',
  description:
    'Enable one or more plugins in the running session. Resolves every ' +
    'required dependency in one call. Optionally writes enabledPlugins.<id> ' +
    'to a config file so the choice survives a restart. Moves no tools: the ' +
    "new plugin's tools are registered but not mounted; mount the ones you " +
    'need with runtime__mount_tool.',
  inputSchema: {
    type: 'object',
    properties: {
      ids: {
        type: 'array',
        items: { type: 'string' },
        description: 'Plugin ids to enable.',
      },
      persist: {
        type: 'boolean',
        description:
          'When true, write enabledPlugins.<id> for every enabled plugin to a config file.',
      },
      scope: {
        type: 'string',
        enum: ['project', 'user'],
        description: 'Config scope to write to. Defaults to "project".',
      },
    },
    required: ['ids'],
    additionalProperties: false,
  },
  execute: async input => {
    const ids = (Array.isArray(input.ids) ? input.ids : [])
      .map(id => (typeof id === 'string' ? id.trim() : ''))
      .filter(id => id.length > 0);
    if (ids.length === 0) {
      throw new Error('bootstrap.enable_plugin requires at least one id.');
    }
    const persist = input.persist === true;
    const scope = input.scope === 'user' ? 'user' : 'project';

    const statuses = registration.listPlugins();
    const known = new Set(statuses.map(s => s.id));
    const unknown = ids.filter(id => !known.has(id));
    if (unknown.length > 0) {
      throw new Error(
        `Unknown plugin id(s): ${unknown.join(', ')}. ` +
          `Available: ${statuses
            .map(s => s.id)
            .sort()
            .join(', ')}`
      );
    }

    const closure = registration.resolvePluginEnableClosure(ids);
    const enabledNow: string[] = [];
    const alreadyEnabled: string[] = [];
    for (const id of closure) {
      const wasEnabled = statuses.find(s => s.id === id)?.enabled === true;
      const ok = await registration.enablePlugin(id);
      if (!ok) continue;
      (wasEnabled ? alreadyEnabled : enabledNow).push(id);
    }

    let persisted: string[] = [];
    let persistError: string | undefined;
    if (persist) {
      const configCap = registration.request<DroneConfigCapability>('config');
      if (!configCap) {
        persistError =
          'The config plugin is not enabled, so persist is unavailable.';
      } else {
        for (const id of closure) {
          await configCap.setValue(scope, `enabledPlugins.${id}`, true);
          persisted.push(id);
        }
      }
    }

    return JSON.stringify(
      {
        enabledNow,
        alreadyEnabled,
        unknown,
        persisted,
        persistError,
        reminder:
          enabledNow.length > 0
            ? 'Tools from these plugins are registered but NOT mounted. ' +
              'Call runtime__list_tools with the plugin id, then ' +
              'runtime__mount_tool for each tool you need.'
            : undefined,
      },
      null,
      2
    );
  },
});
```

### Step 7 — Engine tests (agent: tester)

Depends on Steps 2, 3, 5. File: `drone-agent/test/plugin-engine.test.ts`.

1. **Only the new plugin's hooks run.** Build two plugins, A (default-enabled) and B (off). Count each plugin's `onPluginsLoaded` and `onSessionStart` calls. Enable B. Assert: A's counters did not move. B's counters went up by one each. This is the bite check for the decision.
2. **`resolvePluginEnableClosure` order.** Declare `outer` requires `mid`, `mid` requires `inner`. Assert `resolvePluginEnableClosure(['outer'])` returns `['inner', 'mid', 'outer']`. Assert de-duplication when both `inner` and `outer` are requested.
3. **Closure errors.** Assert a throw on an unknown id and on a cycle.
4. **`addExternalPlugin` also tags.** Assert the same "only the new plugin's hooks" rule for `addExternalPlugin`.

Keep the existing test at `:929` as it is. It uses one plugin, so it still passes.

### Step 8 — Bootstrap tool tests (agent: tester)

Depends on Step 6. File: `drone-agent/test/bootstrap.test.ts`.

Build the engine with `bootstrapPlugin` and a fake `configPlugin`, or the real `createConfigPlugin()` from `config-plugin.test.ts`. Follow the temp-directory pattern in `config-plugin.test.ts` (`mkdtemp`, `process.chdir`, cleanup).

1. **Tool is reachable.** Assert `bootstrap__enable_plugin` is registered.
2. **Enable one plugin.** Enable a disabled test plugin. Assert `enabledNow` names it and its tools are registered.
3. **Dependency closure in one call.** With `outer`/`mid`/`inner`, enable `outer` in one call. Assert all three are in `enabledNow`, in dependency order.
4. **Persist writes the whole closure.** Call with `persist: true`, `scope: 'project'`. Read the config file. Assert `enabledPlugins` holds all three ids.
5. **Reminder present.** Assert `reminder` names the mount follow-up when `enabledNow` is not empty.
6. **Unknown id.** Assert a throw that names the unknown id.
7. **No persist when `persist` is absent.** Assert the config file is not written.

### Step 9 — Docs, ADR, changeset (agent: coder)

Depends on Step 6.

1. **ADR 330** — `docs/adr/330-bootstrap-enable-plugin-tool.md`. Record: the bootstrap home and its scope, the no-mount rule, the closure rule, the hook-tagging rule with the five unsafe cases, the whole-closure persist rule, and the known limitation.
2. **`docs/agents/dynamic-plugin-enabling.md`** — correct the first paragraph. A tool now exposes `enablePlugin`. Describe the closure primitive and the hook-tagging rule.
3. **`docs/agents/bootstrap-plugin.md`** — add `bootstrap__enable_plugin` to the Tools list. Remove the sentence "There is no install tool and no setup workflow" only if it becomes false; the tool is not a setup workflow, so keep the sentence and add the tool.
4. **`drone-agent/src/plugins/bootstrap/content/knowledge/plugins.md`** — correct the "How to enable a plugin" list. Item 3 now says: ask the agent to call `bootstrap__enable_plugin`. The old sentence "No tool can turn a plugin on in the running session" is now false. Remove it.
5. **Changeset** — add a minor changeset for `drone-agent` (new tool, new behavior) and `drone-core` (new registration members). Follow an existing changeset in `.changeset/`.

### Step 10 — Final check (agent: reviewer)

Run every check in the Validation criteria section. Confirm each one. Report each result.

## Validation criteria

All are mandatory.

1. **LSP is clean.** No errors in `drone-agent`, `drone-core`, or `drone-swarm-common`. Use the connected typescript server.
2. **`pnpm -r run build` passes** with zero errors.
3. **`pnpm run lint` passes** with zero errors. Re-read any file before a later edit, because prettier may reformat it.
4. **`pnpm run test` passes.** The whole fast suite is green. The new tests in Steps 7 and 8 pass.
5. **The hook-fix bite check holds.** Revert Step 2 only. Run the Step 7 test "Only the new plugin's hooks run". It must fail. Restore Step 2.
6. **The tool is reachable.** The Step 8 test "Tool is reachable" passes.
7. **The closure order is correct.** The Step 7 order test returns `['inner', 'mid', 'outer']`.
8. **Persist is complete.** The Step 8 persist test shows all closure ids in the config file.
9. **No unsafe re-run remains.** `grep` shows no other caller runs all `onPluginsLoaded` hooks on enable. Confirm `doEnablePlugin` and `doAddExternalPlugin` both filter by plugin id.
10. **Docs are true.** No file still says "No tool can turn a plugin on in the running session". `dynamic-plugin-enabling.md` names the tool.
11. **ADR 330 exists** and records the known limitation.
12. **The changeset exists** for `drone-agent` and `drone-core`.

## Files touched

- `drone-agent/src/runtime/plugin-engine.ts` (Steps 1, 2, 3, 5)
- `drone-core/src/plugin-system.ts` (Step 4)
- `drone-agent/src/plugins/bootstrap/index.ts` (Step 6)
- `drone-agent/test/plugin-engine.test.ts` (Step 7)
- `drone-agent/test/bootstrap.test.ts` (Step 8)
- `docs/adr/330-bootstrap-enable-plugin-tool.md` (Step 9)
- `docs/agents/dynamic-plugin-enabling.md` (Step 9)
- `docs/agents/bootstrap-plugin.md` (Step 9)
- `drone-agent/src/plugins/bootstrap/content/knowledge/plugins.md` (Step 9)
- `.changeset/<name>.md` (Step 9)

## Related

- `plan-seed-plugin-enable-tool` — the seed for this tool. This plan supersedes its status and its D1-D5 recommendations.
- `drone-agent-bootstrap-discoverability-gaps-2026-12-11` — gap A: "nothing inside a session can enable a plugin".
- `docs/agents/dynamic-plugin-enabling.md` — the contributor doc.
- ADR 105 — tools register unmounted by default.
- ADR 294 — the bootstrap plugin as a knowledge base and playbooks.
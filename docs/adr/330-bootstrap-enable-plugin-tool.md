---
tags:
  [
    decision,
    drone-agent,
    drone-core,
    bootstrap,
    plugin-system,
    plugin-engine,
    enable-plugin,
    hook-lifecycle,
    beta,
  ]
related: [294-bootstrap-kb-and-playbooks.md, 105-runtime-level-list-mount.md]
---

# 330 — `bootstrap__enable_plugin`: enable a plugin in the running session

**Summary**

The `bootstrap` plugin gains a tool, `bootstrap__enable_plugin`, that enables one
or more plugins in the **running** session and can persist the choice. Before
this, no tool and no slash command could enable a plugin mid-session. The engine
exposed `enablePlugin`, but no plugin could reach it. This ADR also fixes a
defect in the engine's catch-up hook handling.

## Context

The `bootstrap` plugin is a knowledge base and a set of setup playbooks. It is
opt-in (`defaultEnabled: false`). A user turns it on to get setup help and then
asks the agent to turn on other plugins. Until this change, the agent could only
write `enabledPlugins.<id>` through `config__set`, and the plugin came on at the
next start.

The engine's `doEnablePlugin` had a second defect. After it registered a plugin,
it re-ran **every** plugin's `onPluginsLoaded` and `onSessionStart` callbacks,
not only the new plugin's. A read-only audit found five registrations where a
second run is unsafe:

| plugin             | hook            | effect of a second run                                   |
| ------------------ | --------------- | -------------------------------------------------------- |
| `search`           | onPluginsLoaded | calls `registerPromptFragment` again → the engine throws |
| `prompt-file`      | onPluginsLoaded | same — throws                                            |
| `mcp` (default-on) | onPluginsLoaded | `connectServer` has no guard → leaks a client            |
| `self-improvement` | onPluginsLoaded | appends a second recall enhancer                         |
| `swarm`            | onSessionStart  | re-emits the one-shot `sessionStarted` event             |

Because `mcp` is default-enabled, its unsafe branch fired on every enable. And
enabling `search` mid-session would make the enable itself throw.

## Decision

### D1 — The tool lives in `bootstrap`, for the setup flow

The tool serves the setup flow. `bootstrap` is the "I do not know what to turn on
yet" entry point. The tool is not general reach: it is only on a session where
`bootstrap` is already on. No new default-enabled `plugins` plugin is added, and
`bootstrap` stays opt-in.

### D2 — The tool does not mount tools

Under ADR 105, a newly enabled plugin's tools register **unmounted**. The tool
does not mount them. The result carries a reminder to call `runtime__list_tools`
and then `runtime__mount_tool`. This uses the existing runtime meta-tools and
needs no new mounting machinery.

### D3 — One call resolves the required dependency closure

If a requested plugin needs another plugin that is off, the tool turns on the
whole required chain, dependencies first. `swarm` requires `persona` and
`config`; without this rule, `enable_plugin { ids: ["swarm"] }` would throw.

### D4 — The engine runs only the new plugin's catch-up hooks

Each `onPluginsLoaded` and `onSessionStart` callback is tagged with its owning
plugin id. On enable, the engine runs only the hooks whose id matches the plugin
that was just enabled. This gives the new plugin its one-time startup work
(`search` registers its fragment, `mcp` connects, `swarm` wires up) and never
re-runs another plugin's hook.

### D5 — The engine exposes one read primitive

The engine gains `resolvePluginEnableClosure(ids)`. It returns the ids plus
every required transitive dependency, dependency first, de-duplicated. It
re-uses the existing `sortPluginsByDependencies` so the order rule lives in one
place. `bootstrap` calls the primitive, then calls `enablePlugin` per id. The
order rule is not copied into the plugin.

### D6 — Persist the whole closure

`persist: true` writes `enabledPlugins.<id>` for every id in the closure, not
only the requested ids. Persisting a request without its required dependencies
would make the next start fail: the engine throws when a non-optional
dependency is not enabled. `persist` defaults to `false`. `scope` defaults to
`project`. The write re-uses the config plugin's capability `setValue`. The
config plugin's canonical `DroneConfigCapability` in `drone-core` does not
declare `setValue`, so the tool names the subset it needs with a structural
type at the call site.

## Known limitation

After D4, an already-enabled plugin no longer refreshes when a new provider
plugin appears. Example: the `skills` broker does not re-scan when a new skill
provider is enabled mid-session. No current setup flow needs this. Capabilities
are read lazily. A follow-up could pass the newly-enabled ids to the other
plugins' hooks, but that is not built here.

## Consequences

- `DronePluginRegistration` gains `enablePlugin` and
  `resolvePluginEnableClosure`. Every implementer must supply them. The test
  mock registrations were swept.
- The engine's hook buckets for `onPluginsLoaded` and `onSessionStart` now hold
  `{ pluginId, fn }` entries, not bare callbacks.
- Enabling a plugin mid-session is now safe for `search`, `prompt-file`, `mcp`,
  `self-improvement`, and `swarm`.
- The docs and the bootstrap content stop saying "No tool can turn a plugin on
  in the running session".

# Dynamic Plugin Enabling

The plugin engine supports `enablePlugin(pluginId)` — dynamically enabling and registering a plugin mid-session. The `bootstrap` plugin exposes it to the agent through the `bootstrap__enable_plugin` tool, so a session that has `bootstrap` enabled can turn on other plugins. Plugins also reach it through `registration.enablePlugin` and `registration.resolvePluginEnableClosure` (ADR 330).

## Behavior

- Returns `false` if the plugin ID is unknown
- Returns `true` (idempotent) if the plugin is already enabled
- Throws if a non-optional dependency is not enabled
- Registers tools, workflows, hooks, and capabilities
- Runs the **new plugin's** `onPluginsLoaded` and `onSessionStart` hooks for catch-up

## Hook catch-up is scoped to the new plugin

Each `onPluginsLoaded` and `onSessionStart` callback is tagged with its owning plugin id. On enable, the engine runs only the hooks whose id matches the plugin just enabled. It does not re-run another plugin's hook. A re-run is unsafe: `search` and `prompt-file` call `registerPromptFragment` again (the engine throws), `mcp` re-connects with no guard (leaks a client), `self-improvement` appends a second recall enhancer, and `swarm` re-emits the one-shot `sessionStarted` event. See ADR 330.

## Resolving the dependency closure

`resolvePluginEnableClosure(ids)` returns the ids plus every required transitive dependency, dependency first, de-duplicated. It re-uses `sortPluginsByDependencies`, so the order rule lives in one place. It throws on an unknown id, a cycle, or a missing non-optional dependency. A caller that wants one-call enablement resolves the closure first, then calls `enablePlugin` per id. The `bootstrap__enable_plugin` tool does exactly this.

## CLI Flag

The `--plugin` CLI flag enables plugins for the current session by writing a `true` override entry into the `enabledPlugins` map (`{ "<id>": true }`) before engine initialization. That override beats an explicit `false` from a config layer and merges over the built-in default plugin set. Supports comma-separated names (`--plugin bootstrap,lsp,git`) and repeated flags.

## In-process config seam

Enabling a plugin mid-session does not by itself make a newly configured provider usable, because the llm broker reads the shared config object at call time and the plugin's config entry may land on disk only. `DroneConfigCapability.applyLive(partial)` closes that gap: it merges a partial config onto the LIVE shared config object in place (the allowlisted sections providers/llm/compaction/session) and fires `onLayersChanged` subscribers, reading and writing no disk. `rebuild()` and `applyLive` share one `applyLiveSectionsInto` helper. The first-run wizard composes `engine.enablePlugin(id)` -> `configCap.applyLive({...})` -> `conversation.setModel(fullId)`. See ADR 329.

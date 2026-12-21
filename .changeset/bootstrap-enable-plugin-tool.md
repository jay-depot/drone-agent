---
'drone-core': patch
'drone-agent': patch
---

The `bootstrap` plugin gains `bootstrap__enable_plugin`: enable one or more plugins in the running session, resolving the required dependency closure in one call, with an optional `persist` flag that writes `enabledPlugins.<id>` to a config file (ADR 330). drone-core: `DronePluginRegistration` gains `enablePlugin` and `resolvePluginEnableClosure`. drone-agent: the engine now tags each `onPluginsLoaded`/`onSessionStart` hook with its owning plugin id and runs only the newly-enabled plugin's hooks on enable, so enabling `search`, `prompt-file`, `mcp`, `self-improvement`, or `swarm` mid-session is safe.

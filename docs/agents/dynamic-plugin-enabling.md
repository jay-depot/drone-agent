# Dynamic Plugin Enabling

The plugin engine supports `enablePlugin(pluginId)` — dynamically enabling and registering a plugin mid-session. The engine calls it internally. No tool and no slash command exposes it, so an agent cannot enable a plugin in the running session. The bootstrap plugin no longer uses it; the bootstrap setup workflows were deleted (ADR 294).

## Behavior

- Returns `false` if the plugin ID is unknown
- Returns `true` (idempotent) if the plugin is already enabled
- Throws if a non-optional dependency is not enabled
- Registers tools, workflows, hooks, and capabilities
- Runs `onPluginsLoaded` and `onSessionStart` hooks for catch-up

## CLI Flag

The `--plugin` CLI flag enables plugins for the current session by writing a `true` override entry into the `enabledPlugins` map (`{ "<id>": true }`) before engine initialization. That override beats an explicit `false` from a config layer and merges over the built-in default plugin set. Supports comma-separated names (`--plugin bootstrap,lsp,git`) and repeated flags.

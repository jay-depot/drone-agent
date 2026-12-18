---
'drone-agent': patch
'drone-core': patch
---

drone-agent + drone-core: the first-run cloud setup (OpenAI, Anthropic, OpenRouter) now discovers the model catalog from the provider's own driver and shows a type-to-filter picker, instead of a stale hardcoded list. The chosen model is activated in the running session with no restart, through a new reusable `DroneConfigCapability.applyLive(partial)` seam (in-process, no disk). The live provider entry carries the literal API key (the in-memory config bypasses `${VAR}` interpolation); the config file keeps the `${VAR}` template and the key stays in the env file. The status bar and startup log show the full `<provider>/<model>` id via a new `DroneLlmCapability.getActiveModelFullId()`, replacing the `raw.includes('/')` heuristic. The config plugin now honours `--config-dir`. (ADR 329)

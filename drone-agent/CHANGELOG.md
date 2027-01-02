# drone-agent

## 0.1.2

### Patch Changes

- fea7e3e: The `bootstrap` plugin gains `bootstrap__enable_plugin`: enable one or more plugins in the running session, resolving the required dependency closure in one call, with an optional `persist` flag that writes `enabledPlugins.<id>` to a config file (ADR 330). drone-core: `DronePluginRegistration` gains `enablePlugin` and `resolvePluginEnableClosure`. drone-agent: the engine now tags each `onPluginsLoaded`/`onSessionStart` hook with its owning plugin id and runs only the newly-enabled plugin's hooks on enable, so enabling `search`, `prompt-file`, `mcp`, `self-improvement`, or `swarm` mid-session is safe.
- 59872fd: drone-agent + drone-core: the first-run cloud setup (OpenAI, Anthropic, OpenRouter) now discovers the model catalog from the provider's own driver and shows a type-to-filter picker, instead of a stale hardcoded list. The chosen model is activated in the running session with no restart, through a new reusable `DroneConfigCapability.applyLive(partial)` seam (in-process, no disk). The live provider entry carries the literal API key (the in-memory config bypasses `${VAR}` interpolation); the config file keeps the `${VAR}` template and the key stays in the env file. The status bar and startup log show the full `<provider>/<model>` id via a new `DroneLlmCapability.getActiveModelFullId()`, replacing the `raw.includes('/')` heuristic. The config plugin now honours `--config-dir`. (ADR 329)
- 6935c2a: drone-agent: first-run setup now saves a cloud API key to an env file (`~/.drone-agent/env`, override with `--env-file <path>`), which the agent loads at startup before it parses the config. Before this change the key was written nowhere, so the next launch failed with "references unset environment variable". The config file keeps the `${VAR}` template and stays shareable. (ADR 327)
- b596f6d: drone-gateway: inbound image attachments (ADR 326). A user can now attach an image to a Matrix message and the agent's turn carries it as a `DroneImageContent`. The adapter fetches the bytes (base64 in-band, no temp files) and the surface merges a batch's images onto the turn; a caption-less image still starts a turn, and E2EE media or an oversize image shows a visible notice instead of being dropped in silence. New per-adapter `media` config block `{ enabled: false, maxBytes: 20971520, maxImages: 20 }`. Local spawn mode only (coordinator mode warns once and drops). `drone-agent` widens `sendUserMessage` to `(prompt, onEvent?, images?)`.
- d77e3c3: drone-agent: the notepad prompt fragment and the `notepad__manage` tool description now state that the notepad belongs to the agent, and that the agent can clear or remove information that is no longer relevant. drone-gateway: the observer instruction now tells a silent observer that most room chatter is not addressed to it, that it must not perform an unassigned task, and that the turn is better spent on a core task. (ADR 322).
- d77e3c3: A tools injection now confirms end to end. drone-core: `DroneSwarmCapability` gains `sendWsFrame`, the outbound partner of `registerWsHandler`. drone-agent: the extensions plugin sends an `injectionAck` after it registers the tools. drone-beacon: the beacon waits for the ack before it relays, and it answers 200 (applied) or 202 (not applied), never a 5xx. drone-coordinator: the coordinator awaits the beacon and reports the result to the node. drone-swarm-common: `injectTools` returns `Promise<{applied}>` with an 8 s timeout. drone-gateway: the gateway registers a session only inside the confirmation callback. A new session no longer waits the full ~5 s readiness timeout. (ADR 325).
- Updated dependencies [fea7e3e]
- Updated dependencies [59872fd]
- Updated dependencies [b596f6d]
- Updated dependencies [d77e3c3]
- Updated dependencies [59bf544]
  - drone-core@0.1.2
  - drone-swarm-common@0.1.2
  - drone-common@0.1.2

## 0.1.1

### Patch Changes

- Runtime changes: the WS5 beacon TLS work (pinned fetch, the `ws` library, the beacon trust store, the `--beacon-https`/`--beacon-cert-path` flags, and the `swarm.beaconCertPath` key); the HTTPS/port default unification and the `subagent__return` pre-mount (ADR 302); `--help` (ADR 299); memory read from disk (ADR 304); the tool-result size guard (ADR 310); persona-frontmatter refusal (BUG-008); the coordinator-link alert bar (ADR 318); and the herdr resume flags.
- 0f310da: Clear the CodeQL "Polynomial regular expression used on uncontrolled data"
  alerts (ADR 312). Six regexes lose a redundant whitespace quantifier or gain a
  non-whitespace anchor: `drone-common/src/persona-frontmatter.ts` (lines 119,
  132), `drone-agent/src/plugins/skills/loader.ts` (lines 59, 74), and
  `drone-agent/src/plugins/memory/store.ts` (lines 117, 125). The behavior is
  unchanged for all real input. One delta is accepted: a whitespace-only list
  bullet is no longer captured.
- Release 0.1.1 — bumps every publishable package on the 0.1.x release line from
  0.1.0.

  Documentation and content truth (ADR 320):

  - The shipped bootstrap knowledge base and its seven playbooks are corrected
    against the code. The retired `--confirm-coordinator-fingerprint` flow is
    replaced with the pre-approval token and loopback certificate paths that
    exist. `--swarm.beacon-url` (parsed but never read) is replaced with
    `--beacon-host`/`--beacon-port`, and every command that enables `swarm` now
    names `persona` too, which it requires. The gateway is documented on the
    coordinator's primary (swarm) port with a pinned certificate and a
    pre-approval token, not the loopback web port. The memory-ingest and gateway
    playbooks name the opt-in `file`/`cron` plugins they drive.
  - Two gates stop the content drifting again: a playbook's tool token must now be
    reachable in the session the playbook describes (availability, not
    registration), and a new retired-token deny-list fails the build on a flag or
    slash command that no longer exists.
  - `docs/agents/swarm-extensions.md` and `mcp-swarm`'s README are corrected: an
    extension reaches a remote coordinator over the primary port with mTLS, a
    pinned certificate, and a pre-approval token.

- c6fd1c7: drone-agent: close the holes in the tool-result size guard (ADR 310). The TUI now receives the capped result (the per-call event fires after the cap). A new `session.maxToolBatchTokensPercent` (default 30) caps one batch of parallel results. The cap is now unconditional (errors included) and applies on every append path. `file__glob` and `file__list` return relative paths, exclude `node_modules` and build output by default, and cap the list (`file.globMaxResults`, default 500). The render blocks now show summaries.
- Updated dependencies [0f310da]
- Updated dependencies
- Updated dependencies [c6fd1c7]
  - drone-common@0.1.1
  - drone-core@0.1.1
  - drone-swarm-common@0.1.1

## 0.1.0

### Minor Changes

- First beta release.

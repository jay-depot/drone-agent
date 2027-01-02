# drone-gateway

## 0.1.2

### Patch Changes

- d77e3c3: drone-gateway: the idle timer is now an inactivity timer. It resets on any activity and on any message, and it fires only after total silence. A hard cap (`TURN_HARD_CAP_MS`, 3600000 ms) bounds one turn. The config key `idleTimeoutMs` (default 300000, `0` disables) controls the timer. A new `onActivity` seam reports activity. `killSession` is preemptive and off the tail, and each session delete is identity-guarded. A restart notice posts where a reply of that round would post. (ADR 323).
- b596f6d: drone-gateway: inbound image attachments (ADR 326). A user can now attach an image to a Matrix message and the agent's turn carries it as a `DroneImageContent`. The adapter fetches the bytes (base64 in-band, no temp files) and the surface merges a batch's images onto the turn; a caption-less image still starts a turn, and E2EE media or an oversize image shows a visible notice instead of being dropped in silence. New per-adapter `media` config block `{ enabled: false, maxBytes: 20971520, maxImages: 20 }`. Local spawn mode only (coordinator mode warns once and drops). `drone-agent` widens `sendUserMessage` to `(prompt, onEvent?, images?)`.
- d77e3c3: drone-gateway: the typing indicator and the read receipt now span the whole turn. The `ServiceAdapter` interface gains optional `setTyping` and `sendReadReceipt` methods. The engine calls `beginProcessing` at turn start and `endProcessing` at turn end. Typing is ref-counted for each adapter and conversation, and it refreshes every 15 s inside the Matrix expiry. An injected message does not start a turn, so it does not set the typing state. (ADR 324).
- d77e3c3: drone-gateway: the Wake Tick can no longer fire one wake-up row more than once. `fireDue` claims a row before it runs the wake, and it skips a row that is already claimed. The claim is an in-memory set for each adapter. `remove` clears the claim. `fireDue` catches a throw, logs it, and continues. (ADR 321, DRONE-GW-BUG-014).
- d77e3c3: drone-agent: the notepad prompt fragment and the `notepad__manage` tool description now state that the notepad belongs to the agent, and that the agent can clear or remove information that is no longer relevant. drone-gateway: the observer instruction now tells a silent observer that most room chatter is not addressed to it, that it must not perform an unassigned task, and that the turn is better spent on a core task. (ADR 322).
- d77e3c3: A tools injection now confirms end to end. drone-core: `DroneSwarmCapability` gains `sendWsFrame`, the outbound partner of `registerWsHandler`. drone-agent: the extensions plugin sends an `injectionAck` after it registers the tools. drone-beacon: the beacon waits for the ack before it relays, and it answers 200 (applied) or 202 (not applied), never a 5xx. drone-coordinator: the coordinator awaits the beacon and reports the result to the node. drone-swarm-common: `injectTools` returns `Promise<{applied}>` with an 8 s timeout. drone-gateway: the gateway registers a session only inside the confirmation callback. A new session no longer waits the full ~5 s readiness timeout. (ADR 325).
- Updated dependencies [fea7e3e]
- Updated dependencies [59872fd]
- Updated dependencies [b596f6d]
- Updated dependencies [d77e3c3]
  - drone-core@0.1.2
  - drone-swarm-common@0.1.2

## 0.1.1

### Patch Changes

- Runtime changes: adapter-scoped scheduling and state keys (ADR 319); the shared-room-id spawn race and conversation-name fixes (BUG-010/BUG-011); the extension injection fixes; executable resolution; the bot-loop circuit breaker (BUG-007); the swarm-console list paging (BUG-006); and the dispatch-error containment and inject-error mapping fixes.
- 85c81f4: drone-gateway: the swarm-console list commands now page by default (50 rows) and refuse a reply larger than 20,000 characters. `swarm.session.list` hides archived sessions unless `--include-archived` is given.
  drone-coordinator: `GET /api/sessions` hides archived sessions by default. Use `?includeArchived=1` to include them. A `limit` of 0 now returns no rows.
- 7eadd01: drone-gateway: a per-surface bot-loop circuit breaker. The Matrix adapter drops only its own `userId` from inbound, so two bots in one room could drive each other without end. A new `loopGuard` config block (on by default, `maxConsecutiveBotTurns` default 4, optional `extraBotIds`) drops the inbound bot message that would exceed the budget before any turn runs, and resets on any human message.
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

- Updated dependencies
- Updated dependencies [c6fd1c7]
  - drone-core@0.1.1
  - drone-swarm-common@0.1.1

## 0.1.0

### Minor Changes

- First beta release.

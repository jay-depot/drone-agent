# drone-gateway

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

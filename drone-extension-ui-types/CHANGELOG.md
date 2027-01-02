# drone-extension-ui-types

## 0.1.2

### Patch Changes

- 59bf544: Version bump only — no runtime changes. Both packages move to `0.1.2` so the workspace
  carries a single release line; neither changed since `0.1.1` (they are leaf packages, so no
  dependency cascade would otherwise reach them).

## 0.1.1

### Patch Changes

- No runtime changes. This package received a version bump only.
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

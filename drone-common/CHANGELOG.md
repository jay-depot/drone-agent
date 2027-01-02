# drone-common

## 0.1.2

### Patch Changes

- 59bf544: Version bump only — no runtime changes. Both packages move to `0.1.2` so the workspace
  carries a single release line; neither changed since `0.1.1` (they are leaf packages, so no
  dependency cascade would otherwise reach them).

## 0.1.1

### Patch Changes

- Runtime changes: a shared persona-frontmatter parser, used by every persona reader (BUG-008), and the CodeQL polynomial-regex fixes (ADR 312).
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

## 0.1.0

### Minor Changes

- First beta release.

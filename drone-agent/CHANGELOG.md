# drone-agent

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

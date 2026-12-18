# drone-swarm-common

## 0.1.1

### Patch Changes

- **BREAKING:** removed the public exports `generateVerificationCode` (from `src/verification.ts`) and `buildCheckServerIdentity` (from `src/coordinator-fetch.ts`). The `ca`-based TLS pinning and the Swarm CA node identity (ADRs 316/317, PR #178) replaced the 4-word verification-phrase flow. An import of either symbol from `drone-swarm-common` no longer resolves. No file in this repository used either symbol.
  This release also contains runtime changes. The same work added `createPinnedFetch`, `ca.ts`, `client-cert.ts`, and `client-cert-enrollment.ts`. It added the coordinator defaults `DEFAULT_COORDINATOR_PORT`, `DEFAULT_COORDINATOR_USE_HTTPS`, and `DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS`. `derivePersonaMetadata` now uses the shared persona-frontmatter parser (BUG-008).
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

- Updated dependencies [0f310da]
- Updated dependencies
- Updated dependencies [c6fd1c7]
  - drone-common@0.1.1
  - drone-core@0.1.1

## 0.1.0

### Minor Changes

- First beta release.

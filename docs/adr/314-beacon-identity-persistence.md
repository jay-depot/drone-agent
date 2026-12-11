---
tags: [decision, adr, swarm, identity, tls]
related: [313-agent-beacon-tls-pinning.md]
---

# 314 — Beacon identity persistence

**Status**: Implemented

## Context

The beacon's id defaulted to `beacon-${Date.now()}`. `loadOrCreateIdentity` is
keyed on the id: when the stored id does not match the id it is given, it
generates a new Ed25519 keypair and overwrites `beacon-identity.json`. Because
the id changed on every run, the keypair churned on every run and the previous
keypair was discarded.

Only the Ed25519 identity churned. The TLS certificate is already stable across
runs (`loadOrCreateTlsIdentity` reuses `beacon-cert.pem`).

## Decision

**D1 — The id is derived from the identity file.** A new `resolveBeaconId`
(`drone-swarm-common/src/identity.ts`) resolves the id in this order: an explicit
`--id` flag, then the id stored in `beacon-identity.json` (via
`readStoredIdentityId`), then a fresh `beacon-<random>` id. The id then lives in
exactly one place — the identity file — so there is no second file to keep in
sync.

**D2 — `loadOrCreateIdentity` is unchanged.** Its id-mismatch semantics (a
changed id makes a new keypair) stay as they are. The coordinator uses it with a
constant `id='coordinator'` and its own `coordinator-identity.json`; the beacon
now passes a stable id, so the mismatch path is not taken on a normal restart.

**D3 — The beacon resolves the id once, early.** `main()` resolves `beaconId`
before `loadOrCreateIdentity` and before the session-end hook, and every later
use reads the local `beaconId`, not `config.beaconId`.

**D4 — The certificate SAN is unchanged.** It stays
`subjectAltName=DNS:localhost,IP:127.0.0.1`. Pinning (ADR 313) ignores the SAN,
so no SAN change is needed.

## Consequences

- The beacon keeps the same id and keypair across two runs.
- The coordinator sees a stable beacon identity; re-approval churn stops.
- An explicit `--id` still overrides, and a fresh install still mints an id.

## Related

- [313-agent-beacon-tls-pinning](313-agent-beacon-tls-pinning.md)

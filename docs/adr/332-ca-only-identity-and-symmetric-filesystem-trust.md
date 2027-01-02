---
tags: [decision, security, tls, ca, coordinator, beacon, swarm]
related:
  [
    317-swarm-ca-node-identity.md,
    316-tls-pinning-via-ca.md,
    258-pre-approval-tokens.md,
    257-extension-node-web-port-transport.md,
    211-beacon-coordinator-trust-hardening.md,
  ]
---

# 332 — CA-only node identity and symmetric filesystem trust

**Status**: Implemented

## Context

ADR 317 made the CA the node identity proof: the coordinator resolves an inbound
client certificate by its leaf public key against `beacon_trust.public_key`.
`beacon_trust.tls_fingerprint` stayed as a fallback and as the mutual-TLS pin
(ADR 316 D6). That column now does redundant work — the CA chain plus the
registered public key proves the same thing — and it is unreliable: a
re-registration that omits the field sets the column to null.

The same-host auto-approve also keyed locality off loopback only
(`isLoopbackIp`), so it failed when the coordinator bound to a non-loopback
address (for example a Tailscale address). The beacon's mirror now is
`isLoopbackHost`, a literal string compare against `localhost`/`127.0.0.1`/`::1`.

## Decisions

**D1 — Delete the `tls_fingerprint` column.** It is removed from the
`beacon_trust` DDL, the port-nullability rebuild DDL, and every read/write. An
idempotent `ALTER TABLE beacon_trust DROP COLUMN tls_fingerprint` migration
drops it from an existing database. `fingerprint_confirmed_at` stays.

**D2 — A client certificate that does not chain to the CA proves nothing.** The
coordinator treats it as "no certificate presented". `evaluateClientCertProof`
returns a two-kind union (`none-presented` | `ca-issued`).

**D3 — A node that does not enroll uses a pre-approval token.** Unchanged.

**D4 — One shared helper `isLocalAddress(address)`.** It lives in
`drone-swarm-common` and is true for loopback or for an address on a local
network interface. It normalises IPv4-mapped IPv6 and bracketed forms.

**D5 — The beacon reads the coordinator certificate from the disk when the
coordinator host is a local address.** `initCoordinatorTrust` gates the
`coordinator-cert.pem` read with `isLocalAddress(opts.coordinatorHost)` in place
of the old loopback-only string compare.

**D6 — The coordinator auto-approves only on BOTH signals.** (a) The socket peer
address is a local address (`isLocalAddress(request.ip)`, from the socket, never
the body), AND (b) the registration public key is found in a configured local
node data directory. The key is looked up with `localNodeKeyMatches`, which scans
`beacon-identity.json` and `node-identity.json` inside each `localNodeDirs` entry
(coordinator config key, default `['~/.drone-beacon']`).

**D7 — This rule replaces loopback-only auto-approve, for beacons AND for
extensions.** Both registration call sites in `routes/beacons.ts` compute the
same `autoApprove` flag. The old `socketIsLocal` option is renamed `autoApprove`.

**D8 — `fingerprint_confirmed_at` and the `confirm-fingerprint` route stay.**
The auto-approve path also sets the field (the same-host filesystem is the
out-of-band channel). The signed announce stays the fallback for manual approval.

**D9 — The `/health` `tlsFingerprint` field stays.** It is the coordinator's own
server certificate fingerprint, unrelated to `beacon_trust`.

**D10 — No hostname resolution.** `isLocalAddress` accepts an IP literal only; a
hostname returns false. A coordinator reached by name is not auto-approved.

## Departure from ADR 316 D6

ADR 316 D6 kept `beacon_trust.tls_fingerprint` as the identity-resolution path
and the mTLS pin. D1 reverses that: the column is gone, and the CA chain plus the
registered public key are the only proof (ADR 317's resolution). `/health`
`tlsFingerprint` (ADR 316's "display output only") and the coordinator server
`rejectUnauthorized: false` flag are untouched.

## Consequences

- A leftover, unreliable column is gone; the identity proof is one path.
- A same-host node auto-approves with no pre-approval token when the key is on
  disk, even when the coordinator binds a non-loopback address.
- A remote caller cannot auto-approve by claiming `host: "localhost"`: the
  socket address is the source of truth, and the key must also be on the
  coordinator host's disk.
- A hostname-addressed local coordinator is not auto-approved. Set
  `localNodeDirs` when a node's data directory is not `~/.drone-beacon`.

## Files

- `drone-swarm-common/src/local-address.ts` (new) — `isLocalAddress`.
- `drone-swarm-common/src/config-file.ts` — `localNodeDirs` key,
  `DEFAULT_LOCAL_NODE_DIRS`, `ServerConfigFile` field, validation.
- `drone-coordinator/src/local-node.ts` (new) — `setLocalNodeDirs`,
  `localNodeKeyMatches`.
- `drone-coordinator/src/index.ts` — `localNodeDirs` config + wiring.
- `drone-coordinator/src/mtls.ts` — drop `resolveBeaconIdByFingerprint`;
  public-key-only resolver; two-kind proof union.
- `drone-coordinator/src/db/init.ts` — DDL + drop migration.
- `drone-coordinator/src/db/beacon-trust.ts` — drop the column; `autoApprove`.
- `drone-coordinator/src/routes/beacons.ts` — two-signal auto-approve.
- `drone-coordinator/src/ip.ts` — deleted (unused).
- `drone-coordinator/src/types.ts`, `drone-coordinator-ui/src/lib/types.ts`,
  `drone-coordinator-ui/src/pages/beacon-detail.tsx` — drop `tlsFingerprint`.
- `drone-beacon/src/coordinator-trust.ts` — local-address disk-read gate.
- `drone-beacon/src/coordinator-client.ts`, `drone-swarm-common/src/extension-server.ts`,
  `drone-swarm-common/src/pre-approval-redeem.ts` — drop `tlsFingerprint` from
  registration bodies.

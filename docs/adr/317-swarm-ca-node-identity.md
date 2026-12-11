---
tags: [decision, security, tls, ca, coordinator, beacon, swarm]
related:
  [
    316-tls-pinning-via-ca.md,
    258-pre-approval-tokens.md,
    257-extension-node-web-port-transport.md,
    122-tofu-fingerprint-pin-socket-secureconnect.md,
  ]
---

# 317 — Swarm CA node identity (coordinator-issued client certificates)

**Status**: Implemented

## Context

`drone-coordinator/src/mtls.ts` resolved an inbound mTLS client certificate to
a node id by looking up the certificate's SHA-256 fingerprint in
`beacon_trust.tls_fingerprint`. That lookup could never match a swarm-CA
certificate: the pre-CA TLS key is RSA-2048 while a CA-issued leaf would be
Ed25519, so the fingerprint stored at registration (of the RSA cert) never
equals the fingerprint of the presented CA cert. Node identity needed to become
a cryptographic proof — chain to a coordinator-held CA plus a leaf public key
that matches the registered `beacon_trust.public_key` — instead of a
fingerprint table lookup.

This ADR builds on ADR 316 (client TLS pinning via `ca`). The coordinator
server flag `rejectUnauthorized: false` stays (new nodes arrive without a
certificate; the permissive window never closes). The WS reverse channel keeps
its admission rules (ADR 257). `beacon_trust.tls_fingerprint` stays as the
fallback. No migration: beta, operators re-provision.

Measured facts (Node 25.9.0 / OpenSSL 3.6.5, ADR 316 session): strict mTLS
(`rejectUnauthorized: true`) refuses certless clients at the handshake, which
would deadlock first enrollment; a permissive server with `ca: <swarm CA
bundle>` lets certless and cert-bearing clients reach the handler, and
`socket.authorized` discriminates them — it is true exactly when the presented
cert chains to the swarm CA. Fastify propagates `ca`/`requestCert`/
`rejectUnauthorized` to the underlying server.

## Decision

**D1 — Separate CA key pair.** The swarm CA is not the ADR 258 token-signing
identity (`coordinator-identity.json`). Role separation: token rotation is
cheap, CA rotation touches every node.

**D2 — Ed25519.** Matches the node identity keys; supported by Node and
OpenSSL 3 for TLS client certs; small and fast.

**D3 — Storage.** `<configDir>/coordinator-ca-key.pem` (PKCS#8, mode 0600) and
`coordinator-ca-cert.pem` (may hold a bundle; current cert first). Self-signed,
3650 days, `CN=drone-swarm-ca`, `basicConstraints=critical,CA:TRUE`,
`keyUsage=critical,keyCertSign,cRLSign`. No encryption at rest (no repo
precedent; the process needs the key at runtime).

**D4 — Leaf lifetime: 24 h default, configurable.** Coordinator config key
`ca.clientCertTtlHours` (shared `ServerConfigFile`; validated: positive finite
number, unknown keys rejected; default 24). Leaf: `basicConstraints=CA:FALSE`,
`keyUsage=digitalSignature`, `extendedKeyUsage=clientAuth`, `CN=<nodeId>`.
OpenSSL signs in whole days (`-days ceil(ttlHours/24)`, min 1), so a sub-day
TTL rounds up to ~24 h.

**D5 — The CSR certifies the node's existing Ed25519 identity key.** No new
client keypair. The cert is an X.509 wrapper over the key already registered in
`beacon_trust.public_key`. The cert file on the node (`node-client-cert.pem`)
is a cache; the durable credential is the identity file.

**D6 — Renewal authentication.** The identity key signs
`${nodeId}:${timestamp}:${csrPem}`; the coordinator verifies the signature
BEFORE signing anything. Freshness window: 5 minutes.

**D7 — One generic issuance endpoint.** `POST /api/beacons/trust/issue`, body
`{nodeId, timestamp, csrPem, sig}`, in the mTLS exemption list (renewal must
work with an expired or absent client cert). Error codes: `INVALID_REQUEST`,
`INVALID_CSR`, `NODE_NOT_REGISTERED` (404), `NODE_NOT_APPROVED` (403),
`NODE_ID_MISMATCH` (403), `STALE_REQUEST` (400), `INVALID_SIGNATURE` (400);
success 201 `{beaconId, certPem, notAfter}`. Any approved trust row
self-serves; a token is needed only for a new remote node's approval.

**D8 — Node resolution: public key primary, fingerprint fallback.** The
presented leaf public key (base64 SPKI DER, same form as
`SwarmNodeIdentity.publicKey`) is looked up via
`getBeaconTrustByPublicKey`; the fingerprint lookup is the fallback for
not-yet-enrolled nodes. `resolveRequestNodeId` = cert path first (fail-closed
when a cert is presented but matches nothing), then the ADR 257 claim path.
`createMtlsMiddleware` uses the cert-only path.

**D9 — Registration anti-spoof second branch.** `evaluateClientCertProof`
classifies the TLS-layer proof: `none-presented` (claim-based registration
proceeds unproven), `ca-issued` (chains to the swarm CA — the server passes the
CA bundle as its `https.ca`, so `socket.authorized` is the chain proof — and
carries the leaf public key), `legacy-fingerprint` (presented fingerprint
matches the claim), `mismatch` (a cert proves nothing the caller claims → 403).
A `ca-issued` cert whose leaf public key equals `body.publicKey` passes with no
fingerprint claim and records the **presented** cert's fingerprint (a stale
claim cannot poison the row). A `ca-issued` cert wrapping a different key is a
spoof → 403.

**D10 — Redemption issues.** The redeem body gains optional `csrPem`; the CSR's
public key must equal the registered client key (checked BEFORE the burn so a
bad CSR does not waste the token; the burn-key envelope is the credential, no
second signature). On success the response gains `{certPem, notAfter}`. The
token schema is unchanged (optional field, backward compatible).

**D11 — WS reverse channel: no enforcement change.** The beacon presents the
CA cert when it holds one, else the legacy RSA server cert. Presentation
migrates opportunistically; `/ws/beacon` dual-port admission (ADR 257) is
untouched.

**D12 — The loopback beacon enrolls too.** Uniform rule: every node with an
HTTPS coordinator link and an approved trust row holds a CA cert. Enrollment is
fail-soft over a plain-HTTP coordinator link (skipped that run, retried on the
next startup) and retried every 60 s while unenrolled. Once enrolled, the
beacon re-runs `loadOrIssueClientCert` every `min(span/4, 1h)`; the cert is
swapped into a mutable holder that the pinned fetch reads per request, so
renewal needs no re-wiring and no restart.
The extension SDK runs the same shared loop
(`createClientCertEnrollment` in `drone-swarm-common`): both presentation
paths read the holder, so a renewed cert presents on the node's next
connection.

**D13 — Future guardrails (do not block the Swarm CA endgame).** (a) The
issuance endpoint is generic: a future session cert is a new profile, not a new
endpoint. (b) Key material flows as PEM strings in memory (`TlsIdentity`
precedent). (c) The disk cert is a cache; the identity file is the source of
truth. (d) Never require a valid client cert for (re)issuance. (e) Session keys
later = identity-signed CSRs, RAM-only; lifetime may ride connection uptime.

**D14 — CA rotation: dual-trust grace.** `coordinator-ca-cert.pem` is a bundle
of PEM blocks; the server `ca` option receives all of them. Issuance signs with
the current (first) cert. Old-cert clients keep working until their leaf
lapses (≤ 24 h). No client-side distribution: clients pin the coordinator
server leaf (ADR 316) and never trusted the CA.

**D15 — Permissions sweep.** `loadOrCreateIdentity` chmods the identity file
0600 on write and self-heals (stat + chmod) on load; the CA key and the
client-cert cache are written 0600 with tmp+rename. Note: OpenSSL 3.6.5 writes
fresh private keys 0600 itself, but truncating an existing file preserves its
prior mode, so the explicit chmod is load-bearing and is covered by
discriminating tests (a 0644 fixture must self-heal).

## Certificate cache and freshness

`drone-swarm-common/src/client-cert.ts` owns the cache
(`<configDir>/node-client-cert.pem`, cert block + PKCS#8 key block, 0600,
tmp+rename). "Fresh" = remaining lifetime ≥ half the span; past that the cert
is reissued. Fail-soft: a failed reissue keeps a still-valid cached cert; only
an expired-or-absent cert yields `undefined` (present the legacy RSA identity
instead). A malformed issuance response is parsed before it can poison the
cache.

## CA rotation drill

The FIRST block of `coordinator-ca-cert.pem` is the signing CA (what
`signCsr` passes as `-CA`/`-CAkey`); the remaining blocks are trust-only.

1. Generate a v2 CA key pair into a scratch directory.
2. Replace `coordinator-ca-key.pem` with the v2 key, and write
   `coordinator-ca-cert.pem` as a bundle: **v2 cert first** (it becomes the
   signing CA), then the v1 cert (still trusted during the grace window).
3. Restart the coordinator: the server `ca` trust now contains both CAs, and
   issuance signs with v2.
4. Nodes reissue (beacon timer, or extension renewal timer) and their new
   certs chain to v2.
5. Old-cert clients keep connecting during the grace window (their certs chain
   to v1, which is still trusted) until the leaf lapses (≤ 24 h).
6. Retire v1 from the bundle once no live cert chains to it.

## Consequences

- Node identity is a chain-of-trust proof plus a registered public key, not a
  fingerprint equality check.
- A stolen leaf cert is valid ≤ `ca.clientCertTtlHours` (default 24) and is
  useless without the identity key for renewal.
- The `mtls.ts` fingerprint resolver is now a fallback; deleting
  `beacon_trust.tls_fingerprint` is a later plan after fleet-wide enrollment.
- Extensions renew: `createExtensionNode` runs the shared enrollment loop
  (60 s retry, `min(span/4, 1h)` renewal) added in the ADR 317 follow-up; a
  long-lived remote extension no longer needs a restart to keep a valid cert.

## Out of scope (follow-ups this unblocks)

- Delete `beacon_trust.tls_fingerprint` after fleet-wide enrollment.
- CA-only enforcement on the primary port + the ADR 257 claimed-id path.
- Session-scoped, RAM-only keys (the Swarm CA endgame).
- The coordinator manages its own beacon (stdio key confirmation).

## Related

- [316-tls-pinning-via-ca](316-tls-pinning-via-ca.md) — the client-pinning
  baseline this builds on
- [258-pre-approval-tokens.md](258-pre-approval-tokens.md) — the redemption
  flow that now also issues certs
- [257-extension-node-web-port-transport.md](257-extension-node-web-port-transport.md)
  — the claimed-id web-port path left unchanged
- [122-tofu-fingerprint-pin-socket-secureconnect.md](122-tofu-fingerprint-pin-socket-secureconnect.md)
  — the fingerprint-pinning lineage this supersedes as the identity proof

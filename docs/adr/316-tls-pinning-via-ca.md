---
tags: [decision, security, tls, codeql, coordinator, beacon, swarm]
related:
  [
    117-tofu-fingerprint-pinning.md,
    119-bidirectional-verification-code.md,
    121-verification-code-ux-fix.md,
    122-tofu-fingerprint-pin-socket-secureconnect.md,
    313-agent-beacon-tls-pinning.md,
  ]
---

# 316 — TLS pinning via `ca` (remove client-side `rejectUnauthorized: false`)

**Status**: Implemented

> **UPDATED by [317-swarm-ca-node-identity](317-swarm-ca-node-identity.md)**:
> node identity at the coordinator is now CA-based — the swarm CA issues
> short-lived client certificates wrapping each node's Ed25519 identity key,
> and the coordinator resolves certificates by leaf public key (the
> fingerprint lookup is the fallback). See ADR 317 for issuance, renewal, and
> the rotation drill.

## Context

CodeQL rule `js/disabling-certificate-validation` (CWE-295/297) flags
`rejectUnauthorized: false`. Four client paths wrote it: the agent→beacon fetch
and WebSocket, the beacon→coordinator fetch and WebSocket, and the
extension→coordinator fetch and WebSocket. The alerts were false positives in
context — the peer certificate is pinned by fingerprint instead (ADR
117/119/121/122 and ADR 313) — but the write is cheap to remove, so the pinning
is rewritten to avoid it entirely. The repository's suppression comments used
the wrong rule id (`js/disabling-certificate-verification`), so the comments
were dead and the alerts were actually cleared by a dismiss action, not by the
comments.

A self-signed certificate is its own root. Node's `ca` option accepts a peer's
leaf PEM directly, and validates the peer against that exact certificate: no
other certificate chains to it, so an attacker certificate is rejected. This
gives the same pin as the fingerprint check, with no `rejectUnauthorized` write.

## Decision

**D1 — Pin with `ca`, not a fingerprint.** Every client pin is
`ca: <peer leaf PEM>` plus `checkServerIdentity: () => undefined`. The `ca`
value IS the pin. The hostname check is not needed because the exact certificate
is pinned. This removes every client-side `rejectUnauthorized: false` write and
the CodeQL alert.

**D2 — No trust-on-first-use.** The peer PEM always comes from disk or a token.
There is no TOFU window. The fingerprint-observer machinery
(`buildCheckServerIdentity`, the socket `secureConnect` observer, `pinWsUpgrade`)
and the `beacon-tls-fingerprint.json` TOFU store are deleted.

**D3 — The pre-approval token carries the coordinator PEM.** The token field
`tlsFingerprint` becomes `tlsCertPem`, and the token signature payload joins
`[durableId, pubKey, tlsCertPem, burnKey]`. `coordinator-trust.json` stores
`tlsCertPem`. Redemption passes `expectedCertPem: token.tlsCertPem` to the
pinned fetch, so a remote node pins the coordinator certificate with no TOFU.

**D4 — The beacon gains the pre-approval token flow.** ADR 258 deferred it. The
beacon accepts `--pre-approval-token-path` (both `=value` and ` value` forms),
redeems the token at startup, and continues to serve (the beacon is
long-running, unlike the one-shot extension redemption). The beacon registers
with its own identity and certificate files (`beacon-identity.json`,
`beacon-cert.pem`).

**D5 — The pin source is a matrix.** The agent→beacon link reads
`beacon-cert.pem` (loopback) or `swarm.beaconCertPath` (remote). The
beacon→coordinator and extension→coordinator links read the shared
`coordinator-trust.json` PEM (written by a loopback coordinator-cert read or by
a token redemption) or the token itself.

**D6 — `beacon_trust.tls_fingerprint` stays.** The coordinator maps an inbound
client certificate to a beacon id with it. The `/health` `tlsFingerprint` field
stays too; it is display output only.

**D7 — The coordinator server flag stays.** The coordinator primary port keeps
`requestCert: true, rejectUnauthorized: false`. There is no swarm certificate
authority, so a certless client must still be admitted at the handshake. The
flag means something materially different server-side: it gates a client, it
does not disable the server's own verification of a pinned peer. It is left
dismissed, not removed.

**D8 — The 4-word verification phrase flow is retired.** `generateVerificationCode`
and the 256-word list are deleted from `drone-swarm-common/src/verification.ts`.
The `verification_code` column, the compare-only `/coordinator/trust` POST
route, the `verificationCode` fields, and the coordinator-UI display are all
removed. `verifyBeaconSignature` and `signBeaconPayload` stay (the pre-approval
token and the fingerprint-confirm announce use them).

**D9 — No migration.** This is beta. Operators re-provision.

## Measured facts

Node 25.9.0, OpenSSL 3.6.5, Fastify 5.12.6.

- A client with `ca: <peer leaf>` validates a self-signed peer. The leaf is its
  own root.
- A server with `requestCert: true, rejectUnauthorized: true` refuses a certless
  client at the handshake. The request handler never runs.
- Fastify propagates `https` options `{ requestCert, rejectUnauthorized, ca }`
  and exposes `request.socket.authorized`.
- Footgun: `requestCert: true` with no `ca` makes Node use the system roots and
  reject every client certificate.

## Consequences

- The CodeQL `js/disabling-certificate-validation` alerts are cleared properly,
  not by suppression and not by dismissal.
- The pin is strictly stronger than TOFU: the peer certificate is pinned from
  the first connection, with no first-use window.
- The peer PEM must reach the client — from a file (agent↔beacon, loopback
  coordinator) or from the pre-approval token (remote coordinator). A wrong PEM
  makes the client refuse the connection with a standard TLS error.
- `@types/ws` declares `checkServerIdentity` as returning `boolean`, while Node
  expects `Error | undefined`. The WebSocket call sites cast the no-op return
  to satisfy the type.

## Retirement

- ADR 117 (TOFU fingerprint pinning) — superseded.
- ADR 119 (bidirectional verification code) — superseded.
- ADR 121 (verification-code UX fix) — superseded.
- ADR 122 (socket `secureConnect` pin) — superseded.

## Related

- [313-agent-beacon-tls-pinning](313-agent-beacon-tls-pinning.md) — the agent→beacon pin this replaces
- [122-tofu-fingerprint-pin-socket-secureconnect](122-tofu-fingerprint-pin-socket-secureconnect.md) — the TOFU mechanism this replaces
- [119-bidirectional-verification-code](119-bidirectional-verification-code.md) — the retired phrase flow
- [121-verification-code-ux-fix](121-verification-code-ux-fix.md) — the retired phrase UX
- [117-tofu-fingerprint-pinning](117-tofu-fingerprint-pinning.md) — the original TOFU mechanism

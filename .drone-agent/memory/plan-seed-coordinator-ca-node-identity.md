---
key: plan-seed-coordinator-ca-node-identity
tags:
  - plan-seed
  - tls
  - ca
  - swarm
  - security
  - coordinator
  - identity
created: 2026-12-10T16:21:27.397Z
updated: 2026-12-10T16:21:27.397Z
---

# Plan Seed: Coordinator CA for node identity

Status: SEED. Do this NEXT, after `plan-tls-pinning-via-ca` completes.
Not ready for hand-off. It needs a design session (grilling) first.

## Goal

Replace the coordinator's database fingerprint lookup with cryptographic node
identity. The coordinator issues a certificate to each node, signed by a
coordinator-held certificate authority (CA).

## Why

Today the coordinator maps an inbound client certificate to a beacon id by
looking up `beacon_trust.tls_fingerprint` (`drone-coordinator/src/mtls.ts:33`).
That is a database lookup, not a cryptographic proof. A CA makes the node
identity verifiable by signature.

## What this does NOT fix

It does NOT remove the coordinator server flag `rejectUnauthorized: false`
(`drone-coordinator/src/index.ts:377`). A new node always arrives without a
signed certificate, so the server must always accept one permissive window for
the enrolment call. That window never closes, because new nodes keep arriving.
This was measured and confirmed in the `plan-tls-pinning-via-ca` session.

So the server flag stays even after this work. That is acceptable. Its removal
was a matter of principle, not a material gain.

## The design sketch (from the planning session)

The pre-approval token redemption already sends a burn-key-signed envelope. That
envelope is also the act that burns the key. Extend it:

1. The node generates a keypair and sends a certificate signing request (CSR)
   in the redemption envelope.
2. The coordinator verifies the burn-key signature. This is the existing check.
3. The coordinator signs the CSR with the swarm CA.
4. The coordinator returns the signed client certificate in the redemption
   response.

The node then holds a CA-signed certificate.

## Why this shape is good

- The token keeps its one-shot property. The private key never enters the token
  file. Only the CSR and the signed certificate travel. The burn key still dies
  on use.
- An earlier "A-strict" design failed this test: it put a long-lived client
  certificate and key in the token file, so the secret outlived the burn.
- The node can trust the redemption reply, because it pins the coordinator
  certificate PEM from the token (established in `plan-tls-pinning-via-ca`).

## Open questions for the design session

1. Where does the CA key pair live? A new file in the coordinator config dir?
   Encrypted? File mode?
2. What is the certificate lifetime? Current TLS certs are 365 days.
3. What is the renewal flow? Does a node re-request before expiry?
4. Does the CA replace `beacon_trust.tls_fingerprint`, or sit beside it?
5. Does the WS reverse channel switch to CA validation?
6. What happens when the CA certificate rotates? Does every node need to
   re-enrol?
7. Is a CSR the right mechanism, or does the coordinator generate the keypair
   and return the private key? (The CSR is better: the private key never leaves
   the node.)
8. Should the loopback beacon also enrol, or keep reading the coordinator cert
   file?

## Related

- `plan-tls-pinning-via-ca` — the preceding plan. It establishes the token PEM
  field that this plan reuses.
- ADR 258 (pre-approval tokens) — the token schema this extends.
- ADR 122 (TOFU pin) — the mechanism this supersedes for node identity.
- `drone-coordinator/src/mtls.ts` — the lookup this replaces.

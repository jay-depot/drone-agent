---
tags: [decision, security, tls, ca, coordinator, beacon, swarm, session-key]
related:
  [
    317-swarm-ca-node-identity.md,
    332-ca-only-identity-and-symmetric-filesystem-trust.md,
    316-tls-pinning-via-ca.md,
    258-pre-approval-tokens.md,
    257-extension-node-web-port-transport.md,
  ]
---

# 333 — RAM-only session keys (workstream 8, item 2)

**Status**: Implemented

## Context

ADR 317 made a CA-issued client certificate the node's wire credential, and
cached it on disk in `node-client-cert.pem`. That cache held the node's
long-lived Ed25519 **identity** private key: any process that read the file
could impersonate the node silently for up to the certificate lifetime (24 h by
default). The credential also never rotated within a process, so a captured
cert had a bounded but generous window.

## Decisions

**D1 — The session key is a connection credential.** It replaces the identity
certificate on the wire. It does not encrypt session content.

**D2 — Lifetime is the process lifetime.** One session key per process. The node
uses it for every connection (HTTP fetch, reverse-channel WebSocket, outbox
flusher) and drops it on exit. A restart mints a new key. The ephemeral private
key lives in RAM only and never touches the disk.

**D3 — The coordinator allows one active session key per identity.** The registry
is a database table `node_session_keys` (`identity_id` PK,
`public_key_fingerprint`, `issued_at`, `updated_at`). It stores only the active
key's public fingerprint, never a secret.

**D4 — The issue endpoint gains a `profile: 'identity' | 'session'` field.** An
identity CSR is resolved by its public key in `beacon_trust` (unchanged). A
session CSR holds an ephemeral key with no trust row, so the request is
authenticated by an identity-key signature over `${nodeId}:${timestamp}:${csrPem}`,
and the coordinator resolves the identity by the signing public key (`nodeId`).

**D5 — Retire `node-client-cert.pem`.** The session key is the sole wire
credential. The identity private key lives only in the identity file, and its
only role is to sign issuance requests.

**D6 — Startup order changes.** Issuance is a **blocking** step, before the
reverse-channel WebSocket opens and before registration. The 60-second loop is
only for renewal failures.

**D7 — Displacement is detected at issuance.** If the previous key for the
identity still has a live reverse-channel connection, the coordinator raises a
loud alert. If not, it logs at info level.

**D8 — A rate backstop also raises the alert.** Two or more replacements for one
identity within a short window (60 s) raise the alert even without a live
connection.

**D9 — On a 401 the node auto-reissues continuously.** It logs an alert, and it
surfaces the alert in its UI. A beacon stamps `sessionKeyDisplacedAt` in
`GET /info` so a connected agent TUI shows the alert; an extension decides per
case.

**D10 — Displacement raises a `publishMutationEvent`.** The event is
`node.sessionKeyDisplaced`, so the coordinator UI alert bar can show it.

## Presentation-time enforcement

`resolveCertNodeId` tries the identity profile first (leaf public key against
`beacon_trust.public_key`), then the session profile: the certificate must chain
to the CA, its `CN` must name a registered node, and its leaf public key's
fingerprint must equal the **active** row in `node_session_keys`. A displaced key
therefore stops resolving on the next request — "one active key" is not only an
issuance-time rule.

## Out of scope

This plan adds a connection credential only. Session content stays in cleartext
on the coordinator (`swarm_events`, `blobs/`) and in the beacon `outbox`. A
stolen identity key can still authenticate and read stored content. Content
access gating is a separate, later plan; content encryption is rejected: it
would break the FTS search index, the transcript, and the chat feed, and it
would make the coordinator a blind relay.

## Consequences

- The identity private key never leaves the identity file; the session private
  key never touches the disk.
- A stolen identity that mints a session key displaces the owner, and the owner
  displaces the rogue. The displacement is a loud, observable event.
- A captured session key dies when the process exits.
- `node-client-cert.pem` and the client-cert enrollment loop are gone;
  `createSessionKeyHolder` replaces them (beacon and extension alike).

## Files

- `drone-coordinator/src/db/init.ts` — `node_session_keys` table.
- `drone-coordinator/src/db/session-keys.ts` (new) — `getSessionKey`,
  `setSessionKey`, `clearSessionKey`.
- `drone-coordinator/src/mtls.ts` — `getClientCertCommonName`,
  `fingerprintPublicKey`, active-key `resolveCertNodeId`.
- `drone-coordinator/src/routes/beacons.ts` — `profile` branch, session issuance.
- `drone-coordinator/src/session-displacement.ts` (new) — displacement detector.
- `drone-coordinator/src/ca.ts` — `getSessionCertTtlHours`.
- `drone-swarm-common/src/session-key.ts` (new) — `issueSessionKey`.
- `drone-swarm-common/src/session-key-holder.ts` (new) — `createSessionKeyHolder`.
- `drone-swarm-common/src/coordinator-fetch.ts` — `onUnauthorized` hook.
- `drone-swarm-common/src/client-cert.ts` — keep `generateCsr` only;
  `client-cert-enrollment.ts` deleted.
- `drone-swarm-common/src/extension-server.ts`, `drone-beacon/src/{index,coordinator-ws,outbox-flusher,coordinator-client,beacon-info}.ts`
  — session-key holder wiring + displacement surfacing.
- `drone-agent/src/plugins/swarm/status-alert.ts`,
  `drone-coordinator-ui/src/{hooks,session-key-alerts,components/session-key-alert-bar}.tsx`
  — displacement alerts.

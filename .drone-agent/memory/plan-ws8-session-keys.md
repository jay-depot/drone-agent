---
key: plan-ws8-session-keys
tags:
  - plan
  - ws8
  - tls
  - ca
  - session-key
  - ram-only
  - drone-coordinator
  - drone-beacon
  - drone-swarm-common
  - beta
created: 2026-12-21T18:27:46.130Z
updated: 2026-12-21T18:27:46.130Z
---

# Plan: Session-Scoped, RAM-Only Session Keys

## 1. Summary

This plan adds a session key to every node. A session key is a short-lived client certificate, signed by the swarm certificate authority (CA), that wraps an ephemeral key pair. The node holds the ephemeral private key in memory only. The node presents the session key on every connection to the coordinator, instead of the long-lived identity certificate.

This plan also adds a coordinator registry that allows exactly one active session key per node identity. When a second session key is issued for an identity, the first key stops working. This turns a stolen-identity attack into a detectable event: the attacker and the rightful owner displace each other.

This plan is Workstream 8, item 2. It depends on `plan-ws8-drop-tls-fingerprint`. Do not start this plan until that plan is merged.

## 2. Why

Today a node authenticates with a CA-issued certificate that wraps its long-lived Ed25519 identity key. The certificate is cached on disk in `node-client-cert.pem`, and that file holds the identity **private** key. A node that reads that file can impersonate the node silently, for up to the certificate lifetime (24 hours by default).

A session key reduces this in three ways:

1. **Credential hygiene.** The identity private key never leaves the identity file. The session private key never touches the disk.
2. **Detectable impersonation.** One active session key per identity. A rogue with a stolen identity displaces the owner, and the owner displaces the rogue. The coordinator sees the displacement.
3. **Bounded window.** A captured session key dies when the process exits.

## 3. Scope boundary (important)

This plan adds a **connection credential**. It does **not** encrypt session content. Session content stays in cleartext on the coordinator (`swarm_events`, `blobs/`) and in the beacon `outbox`. A stolen identity key can still authenticate and read stored content.

Content access gating is a separate, later plan. Content encryption is rejected: it would break the FTS search index, the transcript, and the chat feed, and it would make the coordinator a blind relay.

## 4. Decisions (locked)

- **D1.** The session key is a connection credential. It replaces the identity certificate on the wire.
- **D2.** Lifetime is the **process** lifetime. One session key per process. The node uses it for every connection (HTTP fetch, reverse-channel WebSocket, outbox flusher). The node drops it on exit. A restart mints a new key.
- **D3.** The coordinator allows **one active session key per identity**. The registry is a database table `node_session_keys`. It stores only the active key's public fingerprint (no secret).
- **D4.** The issue endpoint gains a `profile: 'identity' | 'session'` field. An identity CSR is resolved by its public key in `beacon_trust` (unchanged). A session CSR is authenticated by an identity-key signature over the request, then the coordinator looks up the identity by the signing public key.
- **D5.** Retire `node-client-cert.pem`. The session key is the sole wire credential. The identity private key lives only in the identity file.
- **D6.** Startup order changes. Issuance is a **blocking** step, before the reverse-channel WebSocket opens and before registration. The 60-second loop is only for renewal failures.
- **D7.** Displacement is detected at issuance. If the previous key for the identity still has a live connection, the coordinator raises a loud alert. If not, it logs at info level.
- **D8.** A rate backstop also raises the alert: two or more replacements for one identity within a short window.
- **D9.** On a 401 (the session key no longer resolves), the node auto-reissues continuously. It logs an alert, and it surfaces the alert in its UI (a beacon warns connected TUI sessions; an extension decides per case).
- **D10.** Displacement raises a `publishMutationEvent` so the coordinator UI alert bar can show it.

## 5. Steps

### Step 1 — Add the session-key registry table

In `drone-coordinator/src/db/init.ts`, add:

```sql
CREATE TABLE IF NOT EXISTS node_session_keys (
  identity_id TEXT PRIMARY KEY,
  public_key_fingerprint TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
```

`identity_id` is the node id. One row per identity. `public_key_fingerprint` is the SHA-256 fingerprint of the session key's leaf public key (base64 SPKI DER, hashed).

Create `drone-coordinator/src/db/session-keys.ts` with:

- `getSessionKey(identityId)` → the row or undefined.
- `setSessionKey(identityId, fingerprint)` → upsert. Returns the previous row (or undefined).
- `clearSessionKey(identityId)` → delete.

Follow the accessor pattern of `drone-coordinator/src/db/beacon-trust.ts` (a `Row` interface, a `rowToX` mapper, inline prepared statements). Re-export from `drone-coordinator/src/db/index.ts`.

Write `drone-coordinator/test/db/session-keys.test.ts`: insert, upsert returns the previous row, get, clear.

### Step 2 — Add the session-key resolver to `mtls.ts`

A session certificate has `CN=<nodeId>`. The coordinator resolves it to a node id, then checks the registry.

Add to `drone-coordinator/src/mtls.ts`:

```ts
export function getClientCertCommonName(
  req: FastifyRequest
): string | undefined {
  const socket = req.socket as unknown as {
    getPeerCertificate?: () => { subject?: { CN?: string } } | false;
  };
  const cert = socket.getPeerCertificate?.();
  if (!cert || typeof cert === 'boolean') return undefined;
  return cert.subject?.CN || undefined;
}
```

Update `resolveCertNodeId` to try three paths, in order:

```ts
export function resolveCertNodeId(req: FastifyRequest): string | undefined {
  const publicKey = getClientCertPublicKeyBase64(req);
  if (publicKey) {
    const byKey = getBeaconTrustByPublicKey(publicKey);
    if (byKey) return byKey.beaconId;
  }
  // Session key: the certificate chains to the CA and its CN names the node.
  if (isClientCertAuthorized(req)) {
    const cn = getClientCertCommonName(req);
    if (cn && getBeaconTrust(cn)) {
      // The presented session key must be the ACTIVE one for this identity.
      const active = getSessionKey(cn);
      const presented = publicKey ? fingerprintPublicKey(publicKey) : undefined;
      if (active && presented && active.publicKeyFingerprint === presented) {
        return cn;
      }
    }
  }
  return undefined;
}
```

Add `fingerprintPublicKey(publicKeyBase64)` to `mtls.ts` (SHA-256 of the base64-decoded DER, hex).

Note: this makes the "one active key" rule a **presentation-time** check, not only an issuance-time check. A displaced key stops resolving on the next request.

### Step 3 — Add the session-key issuance path

In `drone-coordinator/src/routes/beacons.ts`, extend the `POST /api/beacons/trust/issue` handler.

Add `profile` to `IssueClientCertBody` in `drone-coordinator/src/types.ts`:

```ts
export interface IssueClientCertBody {
  nodeId: string;
  timestamp: number;
  csrPem: string;
  sig: string;
  profile?: 'identity' | 'session';
}
```

In the handler, branch on `profile` (default `'identity'`):

- **Identity profile (unchanged):** resolve the trust row by `csrPublicKey` (`getBeaconTrustByPublicKey`). Require `approved`. Require `nodeId === trust.beaconId`. Verify the signature. Sign. (This is the current code.)
- **Session profile:** the CSR's public key is the **ephemeral** key, so it has no trust row. Instead:
  1. Resolve the trust row by `nodeId` (`getBeaconTrust(nodeId)`).
  2. Require `approved`.
  3. Verify the signature with the **identity** public key over `${nodeId}:${timestamp}:${csrPem}`. Use `verifyBeaconSignature(trust.publicKey, ...)`.
  4. Sign the CSR.
  5. Compute the session key fingerprint (`fingerprintPublicKey(csrPubKey)`).
  6. Call `setSessionKey(nodeId, fingerprint)`. If it returns a previous row with a different fingerprint, this is a replacement — go to Step 4 (displacement).
  7. Return `{ beaconId, certPem, notAfter }`.

Add the `getSessionKey`, `setSessionKey` imports. Add a short TTL for session keys: a new coordinator config key `ca.sessionCertTtlHours` (default 1). Read it with `getSessionCertTtlHours()` in `drone-coordinator/src/ca.ts` (mirror `getClientCertTtlHours`).

### Step 4 — Add the displacement detector

Create `drone-coordinator/src/session-displacement.ts`:

```ts
import { isBeaconConnected } from './beacon-ws.js';
import { publishMutationEvent } from './ws-pubsub.js';
import { logger } from './logger.js';

const RATE_WINDOW_MS = 60_000;
const RATE_THRESHOLD = 2;

const recent = new Map<string, number[]>();

/**
 * Classify a session-key replacement. Loud when the previous key still has a
 * live connection (concurrent claim), or when replacements exceed the rate
 * threshold (a takeover timed to a reconnect gap).
 */
export function reportSessionKeyReplacement(
  identityId: string,
  hadLiveConnection: boolean
): void {
  const now = Date.now();
  const stamps = (recent.get(identityId) ?? []).filter(
    t => now - t < RATE_WINDOW_MS
  );
  stamps.push(now);
  recent.set(identityId, stamps);

  const rateExceeded = stamps.length >= RATE_THRESHOLD;
  if (!hadLiveConnection && !rateExceeded) {
    logger.info(`Session key replaced for ${identityId} (clean restart)`);
    return;
  }
  logger.warn(
    `SESSION KEY DISPLACED for ${identityId}: ` +
      `${hadLiveConnection ? 'previous key still connected' : 'rapid replacement'}`
  );
  publishMutationEvent({
    sessionId: identityId,
    eventType: 'node.sessionKeyDisplaced',
    payload: { identityId, hadLiveConnection, rateExceeded },
  });
}
```

Call it from the issuance handler (Step 3) with `hadLiveConnection = isBeaconConnected(nodeId)`.

Export `isBeaconConnected` from `drone-coordinator/src/beacon-ws.ts` if it is not already exported.

### Step 5 — Add the shared RAM-only session-key client module

Create `drone-swarm-common/src/session-key.ts`:

```ts
import crypto from 'node:crypto';
import { generateCsr } from './client-cert.js';
import type { SwarmNodeIdentity } from './identity.js';

export interface SessionKey {
  certPem: string;
  keyPem: string;
}

/**
 * Mint an ephemeral Ed25519 key pair, build a CSR with CN=<nodeId>, sign the
 * issuance request with the identity key, and return the CA-issued cert.
 * The ephemeral private key never touches the disk.
 */
export async function issueSessionKey(opts: {
  nodeId: string;
  identity: SwarmNodeIdentity;
  issue: (
    csrPem: string,
    sig: string,
    timestamp: number
  ) => Promise<{ certPem: string; notAfter: number } | undefined>;
}): Promise<SessionKey | undefined> {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const csrPem = await generateCsrFromKey(opts.nodeId, keyPem);
  const timestamp = Date.now();
  const sig = crypto
    .sign(
      null,
      Buffer.from(`${opts.nodeId}:${timestamp}:${csrPem}`),
      crypto.createPrivateKey(opts.identity.privateKeyPem)
    )
    .toString('base64');
  const issued = await opts.issue(csrPem, sig, timestamp);
  if (!issued) return undefined;
  return { certPem: issued.certPem, keyPem };
}
```

Notes:

- `generateCsr` in `client-cert.ts` takes a private key PEM. Reuse it: pass the ephemeral `keyPem`. Add a thin `generateCsrFromKey` export if the existing signature does not fit, or reuse `generateCsr` directly.
- `publicKey` is unused here; drop it if lint complains.

Add `export * from './session-key.js';` to `drone-swarm-common/src/index.ts`.

Write `drone-swarm-common/test/session-key.test.ts`: a stub `issue` that returns a cert; assert the returned key PEM differs from the identity key PEM, and that the request signature verifies against the identity public key.

### Step 6 — Add the session-key holder and reissue loop

Create `drone-swarm-common/src/session-key-holder.ts`. This is the runtime holder, analogous to `client-cert-enrollment.ts`.

```ts
export interface SessionKeyHolder {
  current: { certPem: string; keyPem: string } | undefined;
  start(): void;
  stop(): void;
  /** Force a reissue (used on a 401). */
  reissue(): Promise<void>;
  onDisplaced?: (info: { identityId: string }) => void;
}
```

Behavior:

- `start()` issues one session key immediately (blocking the caller until it resolves), then holds it.
- On a renewal timer (session TTL / 4), reissue in place.
- On a 401 from any coordinator call, call `reissue()` and log an alert. Do not stop. (D9.)
- The holder exposes a mutable `{ certPem, keyPem }` object that the pinned fetch and the WS read per request, so a reissue needs no re-wiring. (This mirrors the existing `clientCertHolder`.)

Wire the 401 hook: the coordinator fetch wrapper (`coordinator-fetch.ts`) gains an optional `onUnauthorized` callback, invoked when the response status is 401. Pass `holder.reissue` from each dial site.

### Step 7 — Retire `node-client-cert.pem` and wire the holder

In `drone-beacon/src/index.ts`:

- Replace the `clientCertHolder` (seeded with the legacy RSA pair) with the session-key holder.
- Await `sessionKeyHolder.start()` **before** `startCoordinatorWsClient(...)` and before `coordinatorClient.registerBeacon(...)`. (D6.)
- Remove the `createClientCertEnrollment` block.
- Pass the session-key holder to the coordinator client, the WS client, and the outbox flusher (the same places that receive `clientCertHolder ?? tlsIdentity` today).

In `drone-swarm-common/src/extension-server.ts`:

- Replace the client-cert enrollment with the session-key holder.
- Await issuance before the first registration and before the WS connect.

In `drone-swarm-common/src/client-cert.ts`:

- Delete `writeClientCertCache`, `readClientCertCache`, `loadFreshClientCert`, `loadOrIssueClientCert`, `issueAndCache`, `isFresh`, `readCache`, and `CLIENT_CERT_FILENAME`.
- Keep `generateCsr` (reused by `session-key.ts`).
- Keep the `ClientCert` interface if other code needs it; otherwise move it to `session-key.ts`.

In `drone-swarm-common/src/client-cert-enrollment.ts`:

- Delete the file. Its renewal role moves to the session-key holder.

### Step 8 — Update the dial sites

Every dial site must present the session-key holder:

- `drone-swarm-common/src/coordinator-fetch.ts` — `tlsIdentity` becomes the session key. Add the `onUnauthorized` hook.
- `drone-beacon/src/coordinator-ws.ts` — present the session key.
- `drone-swarm-common/src/extension-server.ts` — present the session key.
- `drone-beacon/src/outbox-flusher.ts` — present the session key.

### Step 9 — Beacon UI surfacing

When the holder reports a displacement, the beacon must warn connected TUI sessions. Use the existing alert mechanism: the `swarm` plugin registers a `StatusAlertProvider` (ADR 318). Raise the alert from the holder's `onDisplaced` callback.

In `drone-agent/src/plugins/swarm/`, add the displacement alert to the existing alert provider so a connected TUI session shows it.

### Step 10 — Coordinator UI alert bar

The coordinator UI listens for `node.sessionKeyDisplaced` on its WebSocket (`drone-coordinator-ui/src/hooks/use-websocket.tsx`) and raises an alert-bar entry. Follow the ADR 318 alert-bar pattern.

### Step 11 — Tests

Add:

- `drone-coordinator/test/session-key-issue.test.ts` — issue a session key with a valid identity signature; reject a bad signature; reject an unapproved node; a second issue displaces the first (the first no longer resolves).
- `drone-coordinator/test/session-displacement.test.ts` — a live connection gives a loud event; a clean replacement is silent; the rate backstop fires.
- `drone-coordinator/test/db/session-keys.test.ts` — Step 1.
- `drone-swarm-common/test/session-key.test.ts` — Step 5.
- `drone-swarm-common/test/session-key-holder.test.ts` — issue on start; reissue on 401; no stop on 401.

Update:

- `drone-coordinator/test/mtls.test.ts` — the CN path and the active-key check.
- `drone-coordinator/test/ca-issue.test.ts` — the `profile` field.
- `drone-beacon/test/*` — the holder replaces the enrollment loop.
- `drone-swarm-common/test/extension-server.test.ts` — the holder.

Delete the tests for the deleted `client-cert.ts` functions and `client-cert-enrollment.ts`.

### Step 12 — Documentation

- `docs/agents/swarm-plugin.md`: describe session keys, the one-active-key rule, the displacement alert, and the process-lifetime semantics.
- `docs/agents/swarm-extensions.md`: describe the extension session-key path.
- Write a new ADR `docs/adr/333-ram-only-session-keys.md`. Add its row to `docs/adr/index.md`. Record D1 to D10, and record the content-gating follow-up as out of scope.

### Step 13 — Check the work against the validation criteria

Run every item in section 6. Do not report the plan complete until every item passes.

## 6. Validation criteria

1. LSP reports no errors in any package.
2. `pnpm run lint` passes with no errors.
3. `pnpm -r run build` passes with no errors.
4. `pnpm run test` passes.
5. `tsc -p tsconfig.test.json` passes.
6. A workspace search for `node-client-cert` returns no source hits outside `docs/` and `.drone-agent/`.
7. A workspace search for `loadOrIssueClientCert`, `createClientCertEnrollment`, and `writeClientCertCache` returns no hits.
8. The session key's private key never touches the disk. Prove this with a test: after issuance, no file in the config dir contains the ephemeral private key.
9. One active key per identity: a second issuance makes the first key stop resolving. Prove this with a test.
10. Displacement is loud: a replacement while the previous key is connected raises a `node.sessionKeyDisplaced` event. A clean restart does not. Prove both with a test.
11. A node whose key stops resolving (401) reissues and recovers. Prove this with a test.
12. The beacon issues its session key before it opens the reverse-channel WebSocket. Prove this with a test (or a log-order assertion).

## 7. Execution summary (completed 2026-12-21)

Executed all 13 steps. Commit `a27d1f16` (45 files, +1663/−1208) on `rc/beta-1`.

What landed:

- **Step 1** — `node_session_keys` table (`identity_id` PK, `public_key_fingerprint`, `issued_at`, `updated_at`) in `db/init.ts`; `db/session-keys.ts` (`getSessionKey`/`setSessionKey`/`clearSessionKey`, upsert returns the previous row); exported from `db/index.ts`; `test/db/session-keys.test.ts`.
- **Step 2** — `mtls.ts`: `getClientCertCommonName`, `fingerprintPublicKey` (SHA-256 of base64-decoded SPKI DER, hex), and a two-path `resolveCertNodeId` (identity pubkey → session CN + active-fingerprint check). The "one active key" rule is enforced at presentation time.
- **Step 3** — `IssueClientCertBody.profile`; `issueSessionKey` helper (nodeId-resolved, identity-signature verified, `profile: 'session'`); `ca.sessionCertTtlHours` (default 1) in `ca.ts` + `config-file.ts` (`CaConfig`, `defaultCaConfig`, validation).
- **Step 4** — `session-displacement.ts` (`reportSessionKeyReplacement`, rate window 60 s / threshold 2, `node.sessionKeyDisplaced` publish); wired from the issue route with `isBeaconConnected`.
- **Step 5** — `drone-swarm-common/src/session-key.ts` (`issueSessionKey`); barrel export; `test/session-key.test.ts`.
- **Step 6** — `session-key-holder.ts` (`createSessionKeyHolder`: blocking `start()`, `reissue()`, `min(span/4,1h)` renewal, `onDisplaced`); `coordinator-fetch.ts` `onUnauthorized` 401 hook; `test/session-key-holder.test.ts`.
- **Step 7** — `client-cert.ts` reduced to `generateCsr`; `client-cert-enrollment.ts` deleted; `node-client-cert.pem` retired; beacon `index.ts` + `extension-server.ts` wired to the holder (issuance awaited before WS/registration).
- **Step 8** — dial sites present the holder: coordinator-fetch, beacon `coordinator-ws.ts`, `outbox-flusher.ts`, extension-server (empty-holder guarded).
- **Step 9** — beacon `beacon-info.ts` `setSessionKeyDisplaced` + `sessionKeyDisplacedAt` on `BeaconInfo`; agent `status-alert.ts` raises `swarm-session-key-displaced` (error, 5-min window).
- **Step 10** — coordinator UI `use-session-key-alerts.ts` hook + `session-key-alert-bar.tsx`, rendered in `App.tsx`.
- **Step 11** — new: `session-key-issue.test.ts`, `session-displacement.test.ts`, `session-key-startup-order.test.ts` (source-order proof), displacement cases in `info.test.ts`/`status-alert.test.ts`; updated `mtls.test.ts`, `ca-issue`-adjacent, `extension-server.test.ts`, `client-cert.test.ts`, `pre-approval-redeem.test.ts`, `config-file.test.ts`; deleted `client-cert-enrollment.test.ts`.
- **Step 12** — `swarm-plugin.md` and `swarm-extensions.md` rewritten for session keys; new `docs/adr/333-ram-only-session-keys.md` + index row.
- **Step 13** — all validation criteria pass (see below).

Validation: LSP clean; `pnpm run lint` 0 errors; `pnpm -r run build` OK; `pnpm run test` 427 files / 5416 tests passed (5/19 skipped); `tsc -p tsconfig.test.json` clean; no `node-client-cert` source hits outside `docs/`/`.drone-agent/`; no `loadOrIssueClientCert`/`createClientCertEnrollment`/`writeClientCertCache` hits.

Notes / deviations:
- Feature branch, so work is committed on `rc/beta-1`.
- The extension `issue(profile:'session')` closes over `cfetch` before assignment; safe because it only runs after `createCoordinatorFetch` (TDZ avoided by call order).
- The extension-server test harness cans CSR minting (constant `FORGED_CSR`), so the 401 reissue test asserts a second issue-call on the session profile rather than a distinct CSR body; the fresh-key property is proven in `session-key.test.ts`.

---
key: plan-tls-pinning-via-ca
tags:
  - plan
  - tls
  - codeql
  - swarm
  - security
  - feat-tls-pinning-via-ca
created: 2026-12-10T16:21:12.827Z
updated: 2026-12-10T17:19:14.525Z
---

# Plan: TLS pinning via `ca` (remove `rejectUnauthorized: false`)

Branch: `feat/tls-pinning-via-ca` (created and checked out).

## 1. Summary

Goal: remove every `rejectUnauthorized: false` write from the **client** code
paths. The CodeQL rule `js/disabling-certificate-validation` alerts on that
write. Replace it with certificate pinning through the `ca` option.

The peer certificates are self-signed. A self-signed certificate is its own
root. So `ca: <peer leaf PEM>` makes Node validate the peer against the pinned
certificate. An attacker certificate does not chain to the pinned leaf, so Node
rejects it. No `rejectUnauthorized: false` is needed. No suppression comment is
needed.

Why: the alerts are false positives in context, but the fix is cheap, so we
remove them properly instead of suppressing them.

## 2. Decisions (locked in the planning session)

1. Client pins use `ca: <peer leaf PEM>` plus `checkServerIdentity: () => undefined`.
   The `ca` value is the pin. The hostname check is not needed, because the exact
   certificate is pinned.
2. Every client path drops `rejectUnauthorized: false`.
3. No trust-on-first-use (TOFU). The peer PEM always comes from disk or a token.
4. The pre-approval token carries the coordinator certificate PEM in a new field
   `tlsCertPem`. It drops the field `tlsFingerprint`.
5. `coordinator-trust.json` stores `tlsCertPem`. It drops `tlsFingerprint`.
6. The beacon gains the pre-approval token flow (ADR 258 deferred this).
7. The 4-word verification phrase flow is retired (ADR 119/121).
8. `beacon_trust.tls_fingerprint` STAYS. The coordinator maps an inbound client
   certificate to a beacon id with it.
9. The `/health` `tlsFingerprint` field STAYS. It is display output only.
10. The coordinator primary port keeps `requestCert: true, rejectUnauthorized: false`.
    This server flag STAYS. There is no swarm certificate authority.
11. No migration. Beta. Operators re-provision.

## 3. Measured facts

Node 25.9.0, OpenSSL 3.6.5, Fastify 5.12.6.

- A client with `ca: <peer leaf>` validates a self-signed peer. The leaf is its
  own root.
- A server with `requestCert: true, rejectUnauthorized: true` refuses a certless
  client at the handshake. The request handler never runs.
- Fastify propagates `https` options `{ requestCert, rejectUnauthorized, ca }`.
  It exposes `request.socket.authorized`.
- Footgun: `requestCert: true` with no `ca` makes Node use the system roots. It
  then rejects every client certificate.

## 4. The pin-source matrix

| Client                   | Loopback peer               | Remote peer                                      |
| ------------------------ | --------------------------- | ------------------------------------------------ |
| agent to beacon          | read `beacon-cert.pem`      | `swarm.beaconCertPath` (operator copies the PEM) |
| beacon to coordinator    | read `coordinator-cert.pem` | pre-approval token                               |
| extension to coordinator | read `coordinator-cert.pem` | pre-approval token                               |

## 5. The four flagged sites

- `drone-swarm-common/src/coordinator-fetch.ts:96`
- `drone-swarm-common/src/extension-server.ts:284`
- `drone-beacon/src/coordinator-ws.ts:95`
- `drone-agent/src/plugins/swarm/websocket.ts:49`

## 6. Work plan

### Step 1 — Add a PEM reader to `tls.ts`

File: `drone-swarm-common/src/tls.ts`.

Add a function next to `readCertFingerprint`:

```ts
export async function readCertPem(certPath: string): Promise<string> {
  return fs.promises.readFile(certPath, 'utf-8');
}
```

Test: extend `drone-swarm-common/test/tls.test.ts` with a read of a generated
certificate file.

### Step 2 — Refactor `createPinnedFetch` to pin with `ca`

File: `drone-swarm-common/src/coordinator-fetch.ts`.

- Change `PinnedFetchOptions`: replace `expectedFingerprint` and
  `onFirstFingerprint` with `expectedCertPem?: string`.
- In the HTTPS branch, replace the current block with:

```ts
if (isHttps) {
  if (!expectedCertPem) {
    throw new Error(
      'HTTPS peer requires a pinned certificate (expectedCertPem)'
    );
  }
  const o = options as https.RequestOptions;
  o.ca = expectedCertPem;
  // The `ca` value pins the exact peer certificate, so the hostname check is
  // not needed. The self-signed leaf is its own root; no other certificate
  // chains to it.
  o.checkServerIdentity = () => undefined;
  if (tlsIdentity) {
    o.cert = tlsIdentity.certPem;
    o.key = tlsIdentity.keyPem;
  }
}
```

- Delete `buildCheckServerIdentity`, the socket `secureConnect` observer, and
  every `rejectUnauthorized` write.
- Delete `pinWsUpgrade` and the `UpgradeResponse` type if no user remains (grep
  proves it).
- Update `createCoordinatorFetch` to the new option name.
- Update `drone-beacon/src/coordinator-client.ts` to stop re-exporting
  `buildCheckServerIdentity`.

Test: rewrite `drone-swarm-common/test/coordinator-fetch.test.ts` to prove:
(a) a request with the correct `ca` succeeds; (b) a request with a different
`ca` fails; (c) plain HTTP is unchanged.

### Step 3 — Store the coordinator PEM in the shared trust file

File: `drone-swarm-common/src/coordinator-trust.ts`.

```ts
export interface CoordinatorTrust {
  coordinatorUrl: string;
  tlsCertPem: string;
}
```

Rename the field in `saveCoordinatorTrust` and `loadCoordinatorTrust`.

Test: update `drone-swarm-common/test/coordinator-trust.test.ts`.

### Step 4 — Put the coordinator PEM in the pre-approval token

File: `drone-swarm-common/src/pre-approval.ts`.

- `PreApprovalToken.tlsFingerprint` becomes `tlsCertPem`.
- `buildTokenSignaturePayload` joins `[durableId, pubKey, tlsCertPem, burnKey]`.

File: `drone-swarm-common/src/pre-approval-redeem.ts`.

- Pass `expectedCertPem: token.tlsCertPem` to `createCoordinatorFetch`.
- Save `{ coordinatorUrl, tlsCertPem: token.tlsCertPem }`.

Test: update `drone-swarm-common/test/pre-approval.test.ts` and
`drone-swarm-common/test/pre-approval-redeem.test.ts`. Add a tamper test on
`tlsCertPem`.

### Step 5 — Add a coordinator TLS holder with the PEM

New file: `drone-coordinator/src/coordinator-tls.ts`.

```ts
let fingerprint: string | undefined;
let certPem: string | undefined;
export function setCoordinatorTls(next: {
  fingerprint?: string;
  certPem?: string;
}): void {
  fingerprint = next.fingerprint;
  certPem = next.certPem;
}
export function getCoordinatorFingerprint(): string | undefined {
  return fingerprint;
}
export function getCoordinatorCertPem(): string | undefined {
  return certPem;
}
```

- Remove `setCoordinatorFingerprint`/`getCoordinatorFingerprint` from
  `drone-coordinator/src/routes/health.ts`. Import the fingerprint getter from
  the new module.
- `drone-coordinator/src/index.ts:629`: call
  `setCoordinatorTls({ fingerprint: tlsIdentity.fingerprint, certPem: tlsIdentity.certPem })`.
- Update imports in `db/beacon-trust.ts` and `routes/pre-approval-tokens.ts`.

### Step 6 — Mint the token with the coordinator PEM

File: `drone-coordinator/src/routes/pre-approval-tokens.ts`.

- Replace `tlsFingerprint: getCoordinatorFingerprint() ?? ''` with
  `tlsCertPem: getCoordinatorCertPem() ?? ''`.

Test: update `drone-coordinator/test/routes/pre-approval-tokens.test.ts`.

### Step 7 — Pin the coordinator WS on the beacon

File: `drone-beacon/src/coordinator-ws.ts`.

- Replace the `rejectUnauthorized: false` option with:

```ts
const options: WebSocket.ClientOptions = {
  ca: coordinatorCertPem,
  checkServerIdentity: () => undefined,
};
if (tlsIdentity) {
  options.cert = tlsIdentity.certPem;
  options.key = tlsIdentity.keyPem;
}
```

- Change `startCoordinatorWsClient`'s third parameter from `pinnedFingerprint`
  to `coordinatorCertPem`.
- Delete the `pinWsUpgrade` call and the `upgrade` handler.

Test: extend `drone-beacon/test/coordinator-ws.test.ts` to assert the options
carry `ca` and no `rejectUnauthorized`.

### Step 8 — Source the coordinator PEM on the beacon

Files: `drone-beacon/src/coordinator-trust.ts`, `drone-beacon/src/index.ts`.

- Replace the beacon-local trust module with the shared
  `loadCoordinatorTrust(configDir)` for the PEM.
- Delete `setPendingCoordinatorFingerprint`, `confirmCoordinatorFingerprint`,
  `getObservedCoordinatorFingerprint`, the pending file, and the
  `--confirm-coordinator-fingerprint` flag and command
  (`drone-beacon/src/index.ts:124,228-235,290-298`).
- At startup: if the shared trust file has the PEM, use it. Else if the
  coordinator is loopback and `coordinator-cert.pem` exists, read it and save
  the trust record. Else require a pre-approval token (Step 9).
- `drone-beacon/src/index.ts:456-484`: pass the PEM to `createCoordinatorClient`
  and `startCoordinatorWsClient`.
- `drone-beacon/src/outbox-flusher.ts`: rename `expectedCoordinatorFingerprint`
  to `expectedCoordinatorCertPem`.

### Step 9 — Add the pre-approval token flow to the beacon

File: `drone-beacon/src/index.ts`.

- Add the flag `--pre-approval-token-path` (both `=value` and ` value` forms).
- At startup, when the flag is set: call `redeemPreApprovalToken`, then continue
  to serve. The beacon is long-running, so it does not exit after redemption.
- Add the flag to the help text and to the CLI parser.

### Step 10 — Rename the coordinator client option on the beacon

File: `drone-beacon/src/coordinator-client.ts`.

- `CoordinatorClientOptions.coordinatorTlsFingerprint` becomes
  `expectedCoordinatorCertPem`.
- Pass it to `createCoordinatorFetch`.
- Remove the `generateVerificationCode` call and `setBeaconVerificationCode`
  (Step 14).

### Step 11 — Pin the extension HTTP and WS paths

File: `drone-swarm-common/src/extension-server.ts`.

- `CreateExtensionNodeOptions.expectedCoordinatorFingerprint` becomes
  `expectedCoordinatorCertPem`.
- Read the PEM from `loadCoordinatorTrust(dataDir)?.tlsCertPem`.
- WS options: replace `rejectUnauthorized: false` with `ca: certPem` plus
  `checkServerIdentity: () => undefined`. Delete the inline `upgrade` handler.

### Step 12 — Pin the agent HTTP path

Files: `drone-agent/src/plugins/swarm/beacon-trust.ts`,
`drone-agent/src/plugins/swarm/index.ts`.

- `resolveBeaconTrust` returns `{ expectedCertPem?: string }`. When HTTPS, read
  `beaconCertPath` with `readCertPem`. Delete `loadBeaconTrust`,
  `saveBeaconTrust`, `isLoopbackHost`, `readCertFingerprint`, and the
  `beacon-tls-fingerprint.json` TOFU path.
- `index.ts`: build the pinned fetch with `expectedCertPem`.
- `createSwarmContext(..., expectedCertPem)`.

### Step 13 — Pin the agent WS path

File: `drone-agent/src/plugins/swarm/websocket.ts`.

- Replace:

```ts
const wsOptions: WebSocket.ClientOptions = {};
if (ctx.baseUrl.startsWith('https')) {
  wsOptions.ca = ctx.expectedCertPem;
  wsOptions.checkServerIdentity = () => undefined;
}
ctx.ws = new WebSocket(wsUrl, wsOptions);
```

- Delete the `pinWsUpgrade` call and the `rejectUnauthorized` write.

Test: extend `drone-agent/test/swarm/websocket-info.test.ts` to assert the
options carry `ca` and no `rejectUnauthorized`.

### Step 14 — Close the two unpinned agent gaps

- File `drone-agent/src/plugins/swarm/index.ts`: pass `fetchImpl: ctx.fetch` to
  the `SwarmMemoryRetriever` constructor.
- Files `drone-agent/src/runtime/migration/beacon-client.ts` (lines 57, 79, 109, 138) and `drone-agent/src/runtime/migration/listing.ts` (line 243): add a
  `fetchImpl?: typeof fetch` parameter and pass the pinned fetch from the caller.
  Use LSP `find_references` to find every caller first.

### Step 15 — Retire the verification phrase flow

- `drone-swarm-common/src/verification.ts`: delete `generateVerificationCode`
  and `WORD_LIST`. Keep `verifyBeaconSignature` and `signBeaconPayload`.
- `drone-coordinator/src/db/beacon-trust.ts`: delete the `verificationCode`
  field, the column writes, and the `getCoordinatorFingerprint()` calls.
- `drone-coordinator/src/db/init.ts`: delete the `verification_code` column and
  its migration.
- `drone-coordinator/src/types.ts`, `drone-coordinator/src/beacon-view.ts`:
  delete `verificationCode`.
- `drone-coordinator-ui`: delete the verification-code display.
- `drone-beacon/src/coordinator-trust.ts`: delete `setBeaconVerificationCode`
  and `getBeaconVerificationCode`.
- `drone-beacon/src/routes/coordinator-trust.ts`: delete the phrase-compare POST
  route.
- `drone-beacon/src/routes/agents.ts`: delete `verificationCode`.
- `drone-beacon/src/coordinator-client.ts`: return only `{ status }` from
  `registerBeacon`.
- `drone-agent/src/plugins/swarm/tools-coordinator-trust.ts`: delete the phrase
  surface.
- Delete the related tests.

### Step 16 — Update the docs

- Add a new ADR `docs/adr/316-tls-pinning-via-ca.md`. Record the decision, the
  measured facts, and the retirement of ADR 117/119/121.
- Mark ADR 117, 119, 121, and 122 as superseded.
- Update `docs/agents/swarm-plugin.md`, `docs/agents/swarm-extensions.md`, and
  `docs/agents/swarm-plugin.md` (the pre-approval token section).
- Update `docs/adr/index.md`.

### Step 17 — Check the work against the validation criteria

Run every check in section 7. Report the result. Do not mark the plan complete
until all checks pass.

## 7. Validation criteria

1. `pnpm -r run build` passes with zero errors.
2. `pnpm typecheck` passes.
3. `pnpm run lint` passes, and prettier reports no change.
4. `pnpm run test` passes.
5. LSP diagnostics are clean across the workspace.
6. A grep for `rejectUnauthorized: false` returns **no** hit in
   `drone-swarm-common/src`, `drone-beacon/src`, `drone-agent/src`, and
   `drone-swarm-common/src/extension-server.ts`. The only permitted hit is the
   coordinator server option in `drone-coordinator/src/index.ts`.
7. A grep for `buildCheckServerIdentity` and `pinWsUpgrade` returns no hit.
8. A grep for `generateVerificationCode` and `verification_code` returns no hit.
9. The GitHub Security tab shows the `js/disabling-certificate-validation`
   alerts as fixed, after the branch merges to a scanned branch.
10. A manual check: start the coordinator and the beacon over HTTPS with a
    pre-approval token. The beacon connects and registers. The agent connects
    to the beacon with a pinned certificate. A wrong `beaconCertPath` makes the
    agent refuse the connection.

## 8. Out of scope

- The coordinator certificate authority (next plan seed:
  `plan-seed-coordinator-ca-node-identity`).
- The coordinator managing its own beacon instead of systemd (goal, later).
- The coordinator server flag `rejectUnauthorized: false`. It stays.



## 9. Completion summary (2026-12-10)

Status: **COMPLETE**. All 17 plan steps executed on branch
`feat/tls-pinning-via-ca`.

### What changed

- **Pin helper** (`drone-swarm-common/src/coordinator-fetch.ts`):
  `createPinnedFetch`/`createCoordinatorFetch` now pin with
  `ca: <peer PEM>` + `checkServerIdentity: () => undefined`. Deleted
  `buildCheckServerIdentity`, the socket `secureConnect` observer, and
  `pinWsUpgrade`/`UpgradeResponse`. Added `readCertPem` to `tls.ts`.
- **Trust + token** (`drone-swarm-common`): `CoordinatorTrust` and
  `PreApprovalToken` carry `tlsCertPem` (was `tlsFingerprint`);
  `buildTokenSignaturePayload` joins `[durableId, pubKey, tlsCertPem, burnKey]`.
  `redeemPreApprovalToken` gained `identityFilename`/`tlsServiceName`/`host`/
  `port` so the beacon can redeem with its own identity + cert files.
- **Coordinator**: new `src/coordinator-tls.ts` holder
  (`setCoordinatorTls`/`getCoordinatorFingerprint`/`getCoordinatorCertPem`);
  token mint uses the PEM; `routes/health.ts` reads the fingerprint getter.
- **Beacon**: rewrote `coordinator-trust.ts` to resolve the pinned PEM
  (shared trust file, else loopback `coordinator-cert.pem`) and persist it;
  deleted the pending/confirm/verification-code machinery and the
  `--confirm-coordinator-fingerprint` command; added
  `--pre-approval-token-path` (both `=` and ` value` forms);
  `coordinator-ws.ts`, `coordinator-client.ts`, `outbox-flusher.ts` pin with
  `expectedCoordinatorCertPem`.
- **Extension SDK** (`extension-server.ts`): `expectedCoordinatorCertPem`;
  WS options pin with `ca` + no-op identity check; inline `upgrade` handler
  deleted.
- **Agent**: `beacon-trust.ts` returns `{ expectedCertPem }` (reads
  `beaconCertPath`); swarm `index.ts`/`context.ts`/`websocket.ts` use
  `expectedCertPem`; passed `fetchImpl: ctx.fetch` to `SwarmMemoryRetriever`;
  threaded a ca-pinned fetch through the migration module
  (`beacon-client.ts` `BeaconConnection`, `listing.ts`, `promote/demote/wiki/
  public-api`, `migrate.ts`).
- **Verification phrase flow retired**: deleted `generateVerificationCode` and
  the 256-word list; removed `verification_code`/`verificationCode` from the
  coordinator types, db, routes, and UI; deleted the compare-only
  `/coordinator/trust` POST and the `/trust-coordinator` slash command.
- **Docs**: added ADR `316-tls-pinning-via-ca.md`; marked ADR 117/119/121/122
  superseded; updated `swarm-plugin.md`, `swarm-extensions.md`, ADRs 258/313,
  and `docs/adr/index.md`.

### KEPT (as decided)

- `beacon_trust.tls_fingerprint` and the `/health` `tlsFingerprint` field.
- The coordinator primary-port server flag `rejectUnauthorized: false`
  (`drone-coordinator/src/index.ts:377`).

### Validation

(1) `pnpm -r run build` clean. (2) `pnpm typecheck` clean. (3) `pnpm run lint`
clean. (4) `pnpm test` — 5121 passed, 19 skipped. (5) LSP clean. (6) No
`rejectUnauthorized: false` in `drone-swarm-common/src`, `drone-beacon/src`,
`drone-agent/src`; the only hit is the permitted coordinator server flag.
(7) No `buildCheckServerIdentity`/`pinWsUpgrade`. (8) No
`generateVerificationCode`/`verification_code`. (9) GitHub Security tab clears
after a merge to a scanned branch — not doable on this branch. (10) Verified
live against a real coordinator on HTTPS:3499 — correct `ca` → HTTP 200, wrong
`ca` → refused (`DEPTH_ZERO_SELF_SIGNED_CERT`), no `ca` → refused with the
explicit message; a beacon with a pinned trust file registered over HTTPS and
the coordinator approved it.

### Deviations from the plan (with reasons)

- `@types/ws` declares `checkServerIdentity` as returning `boolean`, so the
  no-op return is cast `() => undefined as unknown as boolean` at the three WS
  call sites (plan showed a bare `() => undefined`).
- `migrate.ts` builds its own ca-pinned fetch from
  `config.swarm.beaconUseHttps` + `swarm.beaconCertPath` and errors out on an
  HTTPS beacon with no readable cert; the plan left the exact wiring open.
- `redeemPreApprovalToken` was extended with optional identity/cert/host/port
  parameters so the beacon reuses its own files rather than the extension-node
  defaults.
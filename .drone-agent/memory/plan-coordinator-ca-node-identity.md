---
key: plan-coordinator-ca-node-identity
tags:
  - plan
  - tls
  - ca
  - swarm
  - security
  - coordinator
  - identity
  - feat-swarm-ca
created: 2026-12-10T18:21:36.076Z
updated: 2026-12-10T19:38:31.819Z
---

# Plan: Coordinator CA for node identity (Swarm CA, v1)

Status: COMPLETED 2026-12-10 — all 15 steps executed on `feat/swarm-ca`; completion summary at the end of this entry. Planned 2026-12-10 in a grilling session. Supersedes the seed `plan-seed-coordinator-ca-node-identity`.
Branch: `feat/swarm-ca`, cut from `feat/tls-pinning-via-ca`. This plan needs the ADR 316 code: `coordinator-tls.ts`, the mTLS exemption list, and the `tlsCertPem` token field. If `feat/tls-pinning-via-ca` merges first, cut the branch from its merge target instead.

## 1. Summary

The coordinator holds a certificate authority (CA). It issues a short-lived X.509 client certificate to each swarm node (beacon or extension). The certificate wraps the node's existing long-lived Ed25519 identity key. Nodes present this certificate as their mTLS client certificate. The coordinator resolves an inbound client certificate to a node by the certificate's leaf public key. This replaces the `beacon_trust.tls_fingerprint` database lookup as the primary identity proof.

Why: `drone-coordinator/src/mtls.ts:33` maps a client certificate to a beacon id with a database lookup. A CA makes node identity a cryptographic proof: chain to the swarm CA, plus a leaf public key that matches the registered `beacon_trust.public_key`.

## 2. What this plan does NOT do

- The coordinator server flag `rejectUnauthorized: false` stays (`drone-coordinator/src/index.ts:377`). New nodes arrive without a certificate. The permissive window never closes. The flag stays, dismissed. Confirmed by measurement in the ADR 316 session.
- The WS reverse channel keeps its admission rules. `/ws/beacon` serves two ports, and the web-port claimed-id path has no client certificate (ADR 257). CA-only enforcement is a later plan.
- The `beacon_trust.tls_fingerprint` column stays. It becomes the fallback. Deletion is a later plan, after every node is enrolled.
- No session-scoped, RAM-only keys in this plan. This plan only avoids blocking that future (D13).
- The coordinator still does not manage its own beacon. That is a separate future goal (user noted: eventually they confirm keys over stdio).

## 3. Locked decisions

- **D1 — Separate CA key pair.** Not the ADR 258 token-signing identity (`coordinator-identity.json`). Role separation; rotation semantics differ (token rotation is cheap; CA rotation touches every node); ADR 258 D1 already rejected key reuse.
- **D2 — CA algorithm: Ed25519.** It matches the leaf keys. Node + OpenSSL 3 support Ed25519 TLS certs. Small and fast.
- **D3 — Storage.** `<configDir>/coordinator-ca-key.pem` (PKCS#8, mode 0600) and `coordinator-ca-cert.pem` (may hold a bundle; current cert first). The CA is self-signed, 3650 days, `CN=drone-swarm-ca`, `basicConstraints=critical,CA:TRUE`, `keyUsage=critical,keyCertSign,cRLSign`. No encryption at rest (no encryption precedent exists in the repo; the process needs the key at runtime).
- **D4 — Leaf lifetime: 24 h default, configurable.** New coordinator config key `ca.clientCertTtlHours` (shared `ServerConfigFile`; add to ALLOWED_KEYS + validate; default 24). Leaf cert: `basicConstraints=CA:FALSE`, `keyUsage=digitalSignature`, `extendedKeyUsage=clientAuth`, `CN=<nodeId>`.
- **D5 — The CSR certifies the node's existing Ed25519 identity key.** No new client keypair. The cert is an X.509 wrapper over the key already in `beacon_trust.public_key`. The cert file on the node is a cache. The durable credential is the identity file.
- **D6 — Renewal authentication.** The identity key signs `${nodeId}:${timestamp}:${csrPem}`. The coordinator verifies the signature BEFORE it signs anything. Freshness window: 5 minutes.
- **D7 — One generic issuance endpoint.** `POST /api/beacons/trust/issue`, added to the mTLS exemption list. Any trust row with `status === 'approved'` self-serves a certificate. A token is needed only for a new remote node's approval. Redemption also issues (D10). Issuance never requires a valid client cert.
- **D8 — Node resolution: public key primary, fingerprint fallback.** Presented leaf public key -> `getBeaconTrustByPublicKey` (exists at `drone-coordinator/src/db/beacon-trust.ts:164`; the column is populated for every node). Else fingerprint -> `tls_fingerprint`. One shared resolver in `mtls.ts`. `resolveRequestNodeId` = cert path first, then the claim path (unchanged). `createMtlsMiddleware` uses the cert-only path (no claims). Call sites that inherit: `beacon-ws.ts:376`, `routes/extensions.ts:172/244`, `rate-limit.ts:30`. Reason the fingerprint lookup breaks: the legacy TLS key is RSA-2048 (`tls.ts:70`), the CA cert is Ed25519, so `mtls.ts:33` could never match a CA cert.
- **D9 — Registration anti-spoof second branch.** `routes/beacons.ts:35-46`: presented leaf public key === `body.publicKey` -> pass. Else the legacy fingerprint comparison.
- **D10 — Redemption issues.** The redeem body gains optional `csrPem`. On success the response gains `{certPem, notAfter}`. The token schema is unchanged; the field is optional, so backward compatible.
- **D11 — WS reverse channel: no enforcement change.** The beacon presents the CA cert when it has one; else the legacy RSA server cert. Presentation migrates opportunistically.
- **D12 — The loopback beacon enrolls too.** Uniform. Auto-approved (`isLoopbackIp(request.ip)`, `beacons.ts:59/177`), so no token. Fail-soft over a plain-HTTP coordinator link: skip enrollment that run, retry next startup/timer. Rule: every node with an HTTPS coordinator link and an approved trust row holds a CA cert.
- **D13 — Future guardrails (do not block the Swarm CA endgame).** (a) The issuance endpoint is generic: `{nodeId, timestamp, csrPem, sig}`; a future session cert is a new profile, not a new endpoint. (b) Key material flows as PEM strings in memory (`TlsIdentity.certPem/keyPem` precedent; `createPinnedFetch` reads them per request, `coordinator-fetch.ts:64-65/98-99`). (c) The disk cert is a cache; the identity file is the source of truth. (d) Never require a valid client cert for (re)issuance. (e) Session keys later = identity-signed CSRs, RAM-only; lifetime may ride connection uptime.
- **D14 — CA rotation: dual-trust grace.** `coordinator-ca-cert.pem` is a bundle. The server `ca` option receives all bundled certs. Issuance signs with the current key. Old-cert clients keep working until their cert lapses (<= 24 h). No client-side distribution: clients pin the coordinator server leaf (ADR 316); they never trusted the CA.
- **D15 — Permissions sweep folded in.** Fix `loadOrCreateIdentity` (`drone-swarm-common/src/identity.ts:90` writes the private key with no chmod; umask default is world-readable). Chmod 0600 on write AND self-heal on load. Sweep every other private-key write in the same change.

No migration. Beta: operators re-provision (consistent with ADR 316 D9).

## 4. Steps

**Step 0 — Branch.** Agent: coder. `git checkout feat/tls-pinning-via-ca && git checkout -b feat/swarm-ca`.

**Step 1 — CA module.** Agent: coder. New `drone-swarm-common/src/ca.ts`:

```ts
export interface CaIdentity {
  keyPem: string;
  certs: string[];
  certPath: string;
  keyPath: string;
}
export async function loadOrCreateCaIdentity(
  configDir: string
): Promise<CaIdentity>;
export async function signCsr(
  ca: CaIdentity,
  csrPem: string,
  ttlHours: number
): Promise<{ certPem: string; notAfter: number }>;
export async function csrPublicKeyBase64(csrPem: string): Promise<string>;
```

Generation via openssl CLI through `execFileAsync` with an argv array (the `tls.ts` precedent; never a shell string):

```
openssl genpkey -algorithm ed25519 -out <configDir>/coordinator-ca-key.pem
openssl req -x509 -key <key> -out <cert> -days 3650 -subj /CN=drone-swarm-ca \
  -addext basicConstraints=critical,CA:TRUE -addext keyUsage=critical,keyCertSign,cRLSign
```

chmod 0600 on the key (`tls.ts:162` precedent). The cert file may hold several PEM blocks (D14); the loader splits them into `certs` (current first). `signCsr` runs:

```
openssl x509 -req -in csr.pem -CA <ca-cert> -CAkey <ca-key> -set_serial <random 64-bit> \
  -days <ceil(ttlHours/24), min 1> -extfile <ext> -out cert.pem
```

extfile: `basicConstraints=CA:FALSE`, `keyUsage=digitalSignature`, `extendedKeyUsage=clientAuth`. Temp files in `os.tmpdir()`, mode 0600, deleted after. `notAfter` from `new crypto.X509Certificate(certPem)` (`validToDate`, fallback `new Date(validTo)`). `csrPublicKeyBase64` runs `openssl req -in csr.pem -noout -pubkey`, strips the PEM armor, base64-encodes the SPKI DER — the same form `SwarmNodeIdentity.publicKey` uses.

Test: `drone-swarm-common/test/ca.test.ts` — generate; sign; the issued cert chains to the CA and not to a different CA; `csrPublicKeyBase64` matches the identity's `publicKey`; the key file mode is 0600. Bite: revert the chmod line -> the mode test fails.

**Step 2 — Permissions sweep.** Agent: coder. `drone-swarm-common/src/identity.ts`: chmod 0600 the identity file after write; on load of an existing file, stat and chmod 0600 when group/other bits are set (self-heal). Sweep the repo for other private-key writes (`pre-approval.ts` returns PEM but writes nothing; token files are user-provided).

Test: mode is 0600 after create, and a 0644 fixture self-heals on load. Bite: revert -> both fail.

**Step 3 — Coordinator CA load + config key.** Agent: coder.

- New `drone-coordinator/src/ca.ts`: `setSwarmCa`/`getSwarmCa` holder (mirror `coordinator-tls.ts`).
- `index.ts` `main()`: after the TLS load (~:624), beside the signing-identity load (:636): `setSwarmCa(await loadOrCreateCaIdentity(config.configDir))`. Log the CA cert fingerprint.
- `drone-swarm-common/src/config-file.ts`: add `'ca'` to ALLOWED_KEYS; `CaConfig { clientCertTtlHours?: number }`, default 24; `validateCa` rejects non-positive-finite and unknown keys inside the block (the `embedding`/`ranking` block precedent).

Tests: holder round-trip; config-file cases (valid, invalid, unknown inner key, default). Bite: revert `validateCa` -> the invalid-case test fails.

**Step 4 — Public-key resolver.** Agent: coder. `drone-coordinator/src/mtls.ts`:

```ts
export function getClientCertPublicKeyBase64(
  req: FastifyRequest
): string | undefined;
// req.socket.getPeerCertificate() -> cert.pubkey (SPKI DER Buffer); fallback
// new crypto.X509Certificate(cert.raw).publicKey.export({type:'spki',format:'der'})
export function resolveCertNodeId(req: FastifyRequest): string | undefined;
// pubKey -> db.getBeaconTrustByPublicKey(pubKey)?.beaconId
// else getClientCertFingerprint(req) -> resolveBeaconIdByFingerprint
```

`resolveRequestNodeIdUncached` calls `resolveCertNodeId` first, then the claim path (unchanged). `createMtlsMiddleware` swaps the fingerprint lookup for `resolveCertNodeId` + the existing approval-status check.

Test: a cert whose leaf pubkey is registered resolves; an unknown pubkey with a known fingerprint resolves by fallback; neither -> undefined; middleware still 403s unregistered certs and 403s pending ones. Bite: revert the resolver order -> the pubkey-primary test fails.

**Step 5 — Anti-spoof second branch.** Agent: coder. `routes/beacons.ts` registration handler (:35-46):

```ts
const presentedPubKey = getClientCertPublicKeyBase64(request);
const strongPass = presentedPubKey && presentedPubKey === request.body.publicKey;
if (!strongPass && <legacy fingerprint mismatch>) return 403;
```

Test: a CA-certed client whose leaf pubkey matches `body.publicKey` passes with no `tlsFingerprint` claim; a spoofed `body.publicKey` -> 403; the legacy branch still works. Bite: revert -> the spoof test fails.

**Step 6 — Issuance endpoint.** Agent: coder. New route `POST /api/beacons/trust/issue` (in `routes/beacons.ts` or a new `routes/ca.ts` wired into `routes/index.ts`), body `{ nodeId, timestamp, csrPem, sig }`:

1. `pubKey = await csrPublicKeyBase64(csrPem)`; `trust = db.getBeaconTrustByPublicKey(pubKey)`; missing -> 404 `NODE_NOT_REGISTERED`.
2. `trust.status !== 'approved'` -> 403 `NODE_NOT_APPROVED`.
3. `body.nodeId !== trust.beaconId` -> 403 `NODE_ID_MISMATCH`.
4. `Math.abs(Date.now() - body.timestamp) > 5 * 60_000` -> 400 `STALE_REQUEST`.
5. `verifyBeaconSignature(trust.publicKey, `${body.nodeId}:${body.timestamp}:${body.csrPem}`, body.sig)` fails -> 400 `INVALID_SIGNATURE`.
6. `signCsr(getSwarmCa(), body.csrPem, caConfig.clientCertTtlHours)` -> `{ certPem, notAfter }`.

Add `req.url === '/api/beacons/trust/issue'` to the mTLS exemption list in `mtls.ts` (~L100). Renewal must work with an expired or absent client cert.

Tests: every error code; the success path with a real CA from Step 1; a certless request reaches the route through the middleware. Bite: remove the exemption -> the certless test fails.

**Step 7 — Redemption issues.** Agent: coder. `routes/pre-approval-tokens.ts` redeem handler: body gains optional `csrPem`; after the existing burn-key verification + approve: if `csrPem` present, verify `await csrPublicKeyBase64(csrPem) === trust.publicKey` (the burn-key envelope is the credential; no second signature needed), then `signCsr`. The response gains `certPem`/`notAfter`.

Tests: redeem with CSR -> approved + cert in the response; redeem without CSR -> unchanged shape. Bite: revert signing -> the certPem assertion fails.

**Step 8 — Client-cert cache module.** Agent: coder. New `drone-swarm-common/src/client-cert.ts`:

```ts
export interface ClientCert {
  certPem: string;
  keyPem: string;
}
export async function loadOrIssueClientCert(opts: {
  configDir: string;
  nodeId: string;
  identity: SwarmNodeIdentity;
  issue: (csrPem: string) => Promise<{ certPem: string; notAfter: number }>;
}): Promise<ClientCert | undefined>;
export async function generateCsr(
  nodeId: string,
  privateKeyPem: string
): Promise<string>;
```

Cache file `<configDir>/node-client-cert.pem`. Fresh rule: remaining = validTo - now; reissue when `remaining < span / 2` (span = validTo - validFrom). `generateCsr`: write the identity key to a temp file (0600), `openssl req -new -key <tmpKey> -subj /CN=<nodeId> -out csr.pem`, delete the temp. Any failure -> log + return `undefined` (fail-soft). Cert cache writes are tmp+rename.

Test: with a fake `issue` fn — cached-fresh returns the cache; stale reissues; no cert file issues; failure returns undefined. Bite: revert the freshness branch -> the stale-reissue test fails.

**Step 9 — Widen client-cert parameter types.** Agent: coder. `drone-swarm-common/src/coordinator-fetch.ts`: `PinnedFetchOptions.tlsIdentity` becomes `{ certPem: string; keyPem: string }` (structural; both `TlsIdentity` and `ClientCert` fit; the function reads only those two fields per request). `drone-beacon/src/coordinator-ws.ts`: `startCoordinatorWsClient` identity param -> the same structural type. Existing `TlsIdentity` fixtures keep compiling. No behavior change; tests pass unchanged.

**Step 10 — Beacon enrollment, presentation, renewal.** Agent: coder. `drone-beacon/src/index.ts`:

- Only when `config.coordinatorUseHttps`: create a mutable holder `{ certPem?: string; keyPem: string }` (`keyPem` = `identity.privateKeyPem`).
- After `registerBeacon` (:616 path): call `loadOrIssueClientCert` with `issue = csr => coordinatorClient.issueClientCert(csr, identity)` — a new client method that POSTs the issue endpoint over the pinned cfetch, signing `${beaconId}:${Date.now()}:${csr}` with `signBeaconPayload(identity.privateKeyPem, payload)`. A 403/404 answer means pending/unapproved: warn, retry on the timer.
- Presentation: pass the holder where the RSA identity was the client cert — `createCoordinatorClient` opts (new optional `clientCert`), the outbox flusher, and `startCoordinatorWsClient(coordinatorBase, clientCertPresent ? holder : tlsIdentity, coordinatorCertPem)`. No cert yet -> keep the RSA identity (transition path, D11).
- Renewal/ enrollment timer: no cert yet -> retry every 60 s; cert held -> re-run `loadOrIssueClientCert` every `min(span/4, 1h)`. On success, mutate `holder.certPem`. `unref`'d; cleared on shutdown. `createPinnedFetch` reads `tlsIdentity.certPem` per request, so the next connection uses the new cert with zero plumbing.

Tests: a beacon unit test with a fake `issue` fn — enrolls when approved; skips on plain HTTP; holder mutation is visible to a fake fetch; 403 retries. Bite: revert the holder mutation -> the visibility test fails.

**Step 11 — Extension capture (minimal).** Agent: coder. `drone-swarm-common/src/pre-approval-redeem.ts`: generate a CSR from the node identity, include it in the redeem body, write the returned `certPem` to `<dataDir>/node-client-cert.pem`. `drone-swarm-common/src/extension-server.ts`: on an https connection, when `<dataDir>/node-client-cert.pem` exists and is fresh, present it as the WS client cert. The full extension renewal loop is deferred (a 24 h cert means a long-running remote extension re-issues on restart; documented in Step 12).

Tests: redeem writes the cache; the extension presents it. Bite: revert the cache write -> the test fails.

**Step 12 — Docs.** Agent: coder. New `docs/adr/317-swarm-ca-node-identity.md` (D1–D15, the measured facts, the rotation drill). Update `docs/agents/swarm-plugin.md` (trust section: issuance, renewal, resolution order) and `docs/agents/swarm-extensions.md` (cert capture, presentation, the long-lived-extension caveat). `docs/adr/index.md` gains the 317 row (count 316 -> 317). ADR 258 gets an "UPDATED by 317" note (redeem body/response). ADR 316 gets a pointer note (node identity is now CA-based).

**Step 13 — Reviewer sweep.** Agent: reviewer.

- grep: no new `rejectUnauthorized: false` outside `drone-coordinator/src/index.ts:377`; no shell-string openssl (argv arrays only); chmod 0600 on every new private-key write (`ca.ts`, `client-cert.ts`, `identity.ts`).
- The issue route is in the exemption list. The `resolveRequestNodeId` claim path is untouched. The redeem response is backward compatible.
- No ADR 316 regression: agent->beacon pin, the token `tlsCertPem` field, the `coordinator-trust.json` shape unchanged.

**Step 14 — Final validation.** Agent: tester. Run the criteria in section 6 in order. Record results in the plan's completion summary.

## 5. Out of scope (follow-up plans this one unblocks)

- Delete `beacon_trust.tls_fingerprint` after fleet-wide enrollment.
- CA-only enforcement on the primary port + the ADR 257 claimed-id path.
- Session-scoped, RAM-only keys (the Swarm CA endgame).
- The extension renewal loop.
- The coordinator manages its own beacon (stdio key confirmation).

## 6. Validation criteria

1. LSP: zero diagnostics on every touched file. Run `pnpm -r run build` first — dependent packages resolve types from dist/, so stale diagnostics are otherwise misleading.
2. `pnpm typecheck` clean (exit 0, zero errors).
3. `pnpm -r run build` clean.
4. `pnpm run lint` clean (eslint + prettier).
5. `pnpm test` green (full suite, zero failures). New suites: `drone-swarm-common/test/ca.test.ts`, the CA holder, the config-file `ca` block, the mtls resolver, the anti-spoof route, the issue route, redeem+CSR, the client-cert cache, beacon enrollment, extension capture. Every discriminating test fails when its source change is reverted (bite checks named per step).
6. Greps: no new `rejectUnauthorized: false`; openssl via `execFileAsync` argv arrays only; chmod 0600 on every private-key write.
7. Live E2E (manual, recorded in the completion summary): start a real coordinator and a loopback beacon over HTTPS. The beacon holds `node-client-cert.pem` signed by the CA. The coordinator resolves the beacon by leaf pubkey. Delete the cache file and restart the beacon -> it re-issues with no token and no human.
8. Rotation drill (manual, documented in ADR 317): generate CA v2, append its cert to the bundle, re-sign, renew the beacon -> the new cert chains to v2, and an old-cert client still connects during the grace window.

## Completion summary (2026-12-10)

All 15 steps executed on `feat/swarm-ca`. Commits: 2d24d95a (memory), bb4c1456 (S1-6), d9f2805c (S7), 73314c75+799c314c (S8), f0bc74c1 (S9), e3408c41 (S10), db7b1a29 (S11), e7cf164d (S12), 9e78df3d (S13 doc fix), 70ec2e36 (S14 validation fixes).

Landed: drone-swarm-common `ca.ts` (loadOrCreateCaIdentity/signCsr/csrPublicKeyBase64; bundle loader, current cert first), `client-cert.ts` (generateCsr; loadOrIssueClientCert fail-soft cache: fresh = remaining >= span/2, stale+failed-reissue keeps the cert, expired/absent + failure -> undefined; cache `node-client-cert.pem` 0600 tmp+rename, parse-before-cache), `identity.ts` chmod 0600 on write + self-heal on load. drone-coordinator: `ca.ts` holder (+ clientCertTtlHours holder), `ca.clientCertTtlHours` config block (validated, default 24), mtls.ts pubkey-primary resolver (`resolveCertNodeId`) + `evaluateClientCertProof` (ca-issued via socket.authorized / legacy-fingerprint / mismatch / none-presented), registration anti-spoof second branch (CA-issued + leaf pubkey == body.publicKey passes and records the PRESENTED fingerprint; mismatch/wrong-key -> 403; the server passes the CA bundle into its https options so authorized is a chain proof), `POST /api/beacons/trust/issue` (mTLS-exempt, 6 error codes), redemption issues on optional csrPem (key-match checked BEFORE the burn), `test/registration-ca.test.ts` real-TLS E2E. drone-beacon: `client-cert-enrollment.ts` (mutable holder swapped in place; 60 s retry while unenrolled; min(span/4, 1 h) renewal; stop() on shutdown), coordinator-client `clientCert` holder option + `issueClientCert` method, WS/flusher present the holder; plain-HTTP links skip enrollment. Extensions: redeem offers a CSR and caches the returned cert; createExtensionNode presents the fresh cache cert, falls back to the RSA identity when expired. Docs: ADR 317 (+ index row, ADR 258 UPDATED note, ADR 316 pointer, swarm-plugin.md "Node identity" section, swarm-extensions.md client-cert section + long-lived caveat). Design note settled during execution: the FIRST block of `coordinator-ca-cert.pem` is the signing CA — rotation = v2 key + v2-first bundle, grace = v1 kept as trust-only (docs corrected in 9e78df3d).

Validation: LSP clean; pnpm typecheck / pnpm -r run build / pnpm run lint clean; pnpm test 5183 passed / 19 skipped (409 files); every named bite check proved its discriminating test (chmod self-heal, validateCa, pubkey resolver, spoof 403, issue exemption, redeem signing, freshness branch, holder mutation, redeem cache write, extension presentation); reviewer greps clean (the only `rejectUnauthorized: false` is the coordinator server option, kept by plan; openssl via execFileAsync argv arrays only; 0600 on every key write). Criterion 7 (live E2E, /tmp/ca-e2e, torn down): real coordinator + loopback beacon over HTTPS (bin-driven — dist/index.js has no main() call, the bin script does); the beacon auto-enrolled (~60 s; cache 0600, CN=e2e-beacon, issuer CN=drone-swarm-ca); GET /api/beacons with the CA cert -> 200, certless -> 401; DB proof: public_key == leaf pubkey (b64 SPKI) TRUE and stored tls_fingerprint != leaf fingerprint TRUE — the fingerprint fallback could not have matched, so pubkey resolution is load-bearing; delete-cache + restart reissued with no token and no human (serial BFE43FBD... -> C77C71C0...). Criterion 8 (rotation drill): v2 CA generated; coordinator key swapped + bundle v2-first/v1-second; restart logged v2 fingerprint 74cb9ebd...; GRACE proven (v1-cert client still 200; v1 leaf fails openssl verify vs v2 alone, verifies vs the v1 block in the bundle); reissue under v2 -> serial BCBA74F8..., chains to v2 (verify OK), fails vs v1, live admission 200. Follow-ups (section 5) unchanged and unblocked.
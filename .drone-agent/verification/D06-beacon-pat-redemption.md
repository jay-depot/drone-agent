DEFECT: D6 / D06-beacon-pat-redemption
PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619 (branch fix/tui-markdown-tables)
CLAIM: the beacon's `--pre-approval-token-path` redemption (a) is UNGUARDED (the redeem call is outside any try/catch, `main()` runs bare, and the beacon registers NO `unhandledRejection`/`uncaughtException` handler, so any throw kills the beacon before `app.listen`); (b) is NOT one-shot (the token can be redeemed more than once); (c) registers the node as an EXTENSION rather than a beacon; (d) pins the token's (stale) cert.
SOURCE: memory `diagnosis-beacon-pat-never-burned`; wiki `beacon-pre-approval-token-redemption-defects` (re-checked 2026-12-29)
CLAIM DATE: 2026-12-11 (memory) / re-checked 2026-12-29 (wiki)
ANCHOR: drone-beacon/src/index.ts:451 (`await redeemPreApprovalToken(`) — re-derived by symbol search, not line number
INSTRUMENT: read `redeemPreApprovalToken` call site + `parseArgs` + `main()` in drone-beacon/src/index.ts; `rg -n 'unhandledRejection|uncaughtException' drone-beacon/src`; read drone-swarm-common/src/pre-approval-redeem.ts; read coordinator-side `POST /api/beacons/trust/redeem` (drone-coordinator/src/routes/pre-approval-tokens.ts) and `db.burnPreApprovalToken`/`getPreApprovalToken` (drone-coordinator/src/db/pre-approval-tokens.ts); read the registration consumers (drone-coordinator/src/routes/beacons.ts, db/beacon-trust.ts, extension-registry.ts, beacon-ws.ts); read `createCoordinatorFetch` (drone-swarm-common/src/coordinator-fetch.ts).

READING:
(a) UNGUARDED — CONFIRMED.
drone-beacon/src/index.ts:450-465:
`if (config.preApprovalTokenPath) {`
`await redeemPreApprovalToken({ ... });` (line 451 — outside any try/catch)
`logger.info('Pre-approval token redeemed');`
`}`
The only try/catch blocks in the file are at :190, :580, :596, :603, :675 — none wraps the redeem call. `main()` is invoked bare: `main();` (:693, inside an `import.meta` guard). `rg -n 'unhandledRejection|uncaughtException' drone-beacon/src` -> 0 hits (nesting drone-swarm-common/src -> still 0). `app.listen` is at :676, i.e. after the redeem call; a throw at :451 is an unhandled rejection that kills the process before listen. `parseArgs` (:153) is an if/else-if chain ending at `--help`/`-h` with NO trailing `else` for unknown args — an unrecognized flag is silently dropped.
CONTRAST CONFIRMED: drone-gateway/src/index.ts:148-170 wraps the same helper in try/catch then `console.log('Pre-approval complete. Exiting.'); return;`; mcp-swarm/src/index.ts:207-223 likewise wraps and `return`s after `process.exit(1)` on failure. The beacon does neither.
(b) NOT ONE-SHOT / REDEEMED MORE THAN ONCE — PARTIAL, and the sub-claim as worded is FALSE.
Client side: CONFIRMED not one-shot. After :451 the beacon falls straight through into registration (:467+), server construction (:552), and `await app.listen` (:676). No `return`, no `exit`. The token file is re-read on every start.
"The token can be redeemed more than once": REFUTED. The coordinator burns the token atomically. drone-coordinator/src/routes/pre-approval-tokens.ts:92-97 calls `db.burnPreApprovalToken(durableId, trust.beaconId, Date.now())`; drone-coordinator/src/db/pre-approval-tokens.ts:96-101 runs
`UPDATE pre_approval_tokens SET burned_at = ?, burned_by = ? WHERE durable_id = ? AND burned_at IS NULL`
and returns `result.changes > 0`. The route answers `409 { error: 'Token already used', code: 'TOKEN_ALREADY_BURNED' }`. A second redemption of the same durableId therefore 409s; the helper throws at pre-approval-redeem.ts:98-102.
So the true mechanism: the token burns exactly once; the beacon merely RE-ATTEMPTS on every restart (and would 409 -> unhandled rejection -> crash-loop if the flag were ever added to the unit).
(c) REGISTERS AS EXTENSION — MISATTRIBUTED.
The redeem payload DOES send the extension hint (pre-approval-redeem.ts:60-72):
`body: JSON.stringify({ id, name, host: opts.host ?? '127.0.0.1', port: opts.port, publicKey: identity.publicKey, fingerprintConfirmed: false, extension: { protocolVersion: EXTENSION_PROTOCOL_VERSION } })`
and no `spawnRoots`/`defaultSpawnRoot`. BUT the coordinator does not turn that field into a classification: - `rg -n 'extension' drone-coordinator/src/db/beacon-trust.ts` -> no matches (exit 1). `registerBeaconTrust` (:38-137) writes only `beacon_trust` columns; the field is never persisted and no kind discriminator exists. - drone-coordinator/src/routes/beacons.ts:110-114 uses `request.body.extension` ONLY to version-check (`if (... protocolVersion !== EXTENSION_PROTOCOL_VERSION) reply.code(400)`); it is then forwarded into `trustReq` (:137) but consumed nowhere. - "Is an extension" is a live WS state, not a trust-row property: `isExtension(nodeId)` reads an in-memory map populated only by `setManifest` (extension-registry.ts:31-58); `setManifest` is called only on the inbound reverse-channel `manifest` frame (beacon-ws.ts:158, `handleManifestFrame`). The beacon sends NO manifest frame — `rg -n 'manifest|declareManifest' drone-beacon/src` -> 0 hits (coordinator-ws.ts has no `manifest` branch).
So the sub-claim is true only at the level of "the body carries an extension-protocol version field"; it has no effect on how the coordinator registers or classifies the node. The node is registered as an ordinary `beacon_trust` row either way.
(d) PINS THE TOKEN'S (STALE) CERT — CONFIRMED.
pre-approval-redeem.ts:54-58: `const cfetch = createCoordinatorFetch(opts.coordinatorUrl, token.tlsCertPem, tlsIdentity);`
pre-approval-redeem.ts:103-106: `await saveCoordinatorTrust(opts.dataDir, { coordinatorUrl, tlsCertPem: token.tlsCertPem });`
coordinator-fetch.ts:54-68: when `isHttps` and no `expectedCertPem`, it rejects "HTTPS peer requires a pinned certificate"; otherwise `o.ca = expectedCertPem` (the token's PEM) and `checkServerIdentity = () => undefined`. The pin is the certificate embedded in the token at mint time, not the coordinator's current cert.

VERDICT: PARTIAL
EVIDENCE: drone-beacon/src/index.ts:451 (`await redeemPreApprovalToken({`); drone-beacon/src/index.ts:693 (`main();`); drone-coordinator/src/db/pre-approval-tokens.ts:98 (`... WHERE durable_id = ? AND burned_at IS NULL`); drone-coordinator/src/routes/pre-approval-tokens.ts:92-97 (409 TOKEN_ALREADY_BURNED); drone-swarm-common/src/pre-approval-redeem.ts:56,64-70,105 (`token.tlsCertPem`, `extension: { protocolVersion: EXTENSION_PROTOCOL_VERSION }`); drone-coordinator/src/routes/beacons.ts:110-114 (extension only version-checked); drone-coordinator/src/extension-registry.ts:52 (`isExtension` = `nodes.has(nodeId)`).
FIX INPUTS:

- (a is real) Guard the redeem call: the beacon must try/catch it AND install process-level `unhandledRejection`/`uncaughtException` handlers (or adopt the gateway/mcp-swarm one-shot pattern: redeem, log, exit). `parseArgs` should reject (or warn on) unknown `--flags`.
- (b) The client is not one-shot, so the fix is one of: exit after a successful redeem (gateway/mcp-swarm style), or treat the token as a one-time bootstrap and never re-pass it. The coordinator already burns once (`burned_at IS NULL` guard) — do NOT add a client-side "consume" flag expecting the token to stay valid; a re-attempt returns 409.
- (c) The `extension: { protocolVersion }` hint in the redeem body is inert. Either remove it from the shared helper's beacon path (add a `kind`/no-extension option) or leave it — but no coordinator-side behaviour keys on it, so "beacon registers as an extension" is not what happens. A real extension is identified solely by a WS `manifest` frame the beacon never sends.
- (d) The pin comes from the token; a rotated coordinator cert invalidates an old token's pin. Stale-cert redemption failures are real and land in the (a) hole.
  NOTES: Anchor drift is large: the memory cites :441/:451/:724 and :55-59/:61-74; on the pinned commit the call is :451 (matches) but `main();` is :693 (memory said :724) and the beacon index.ts is 694 lines (memory implied a longer file). Sub-claim (b) is the one that is materially wrong: "redeemed more than once" is the opposite of the coordinator's behaviour — the token is burned once and refuses replay. Sub-claim (c) is misattributed: the extension hint is sent but has no classification effect. (a) and (d) stand as written.

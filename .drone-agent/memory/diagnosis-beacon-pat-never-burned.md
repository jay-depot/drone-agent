---
key: diagnosis-beacon-pat-never-burned
tags:
  - diagnosis
  - swarm
  - beacon
  - coordinator
  - pre-approval-token
  - unhandled-rejection
created: 2026-12-11T15:39:55.925Z
updated: 2026-12-11T15:39:55.925Z
---

# Diagnosis seed: beacon `--pre-approval-token-path` — PAT never burned / no registration

Status: OPEN (2026-12-11). Nothing run, nothing fixed. Observed by user bringing the laptop beacon (`ambicatus`) back up after the ADR 316/317 security upgrade, against `ambiorix:3456` over HTTPS.

## The core defect: the beacon's redemption call has no error handling

`drone-beacon/src/index.ts:441-454` calls `redeemPreApprovalToken(...)` **outside any try/catch**, and `main()` is invoked **bare** at `drone-beacon/src/index.ts:724` (`main();`). The beacon registers no `unhandledRejection`/`uncaughtException` handler (grep in `drone-beacon/src` → 0 hits). Every failure path inside the helper therefore becomes an unhandled rejection → Node 25 exits non-zero **before** `app.listen`, i.e. the beacon never listens and the token is never burned.

Contrast: `drone-gateway/src/index.ts:148-170` and `mcp-swarm/src/index.ts:207-223` wrap the same helper in try/catch and `return` after a one-shot redemption. The beacon adopted a helper whose ADR 258 contract (one-shot run, exits) it does not honour — ADR 258 D8 explicitly *deferred* drone-beacon; `index.ts:441` was added later by the ADR 316/317 commit `1415996`.

## Failure paths that all land in that hole (ranked for this incident)

1. **Coordinator cert rotated by the security upgrade.** `createCoordinatorFetch(url, token.tlsCertPem, tlsIdentity)` (`drone-swarm-common/src/pre-approval-redeem.ts:55-59`) pins the PEM **embedded in the token**; `createPinnedFetch` sets `o.ca = expectedCertPem` (`coordinator-fetch.ts:53-56`). Old token PEM vs regenerated `coordinator-cert.pem` → TLS handshake rejects → helper throws. This is the "after the security upgrade" scenario.
2. **Token minted while the coordinator ran `--no-https`** → `GET/POST /api/pre-approval-tokens` stores `tlsCertPem: ''` (`drone-coordinator/src/routes/pre-approval-tokens.ts:132`) → `createPinnedFetch` rejects "HTTPS peer requires a pinned certificate" (`coordinator-fetch.ts:48-53`).
3. **Public-key mismatch on an existing trust row.** `registerBeaconTrust` throws `Public key mismatch for beacon "<id>"` when a `beacon_trust` row exists with a different `public_key` (`drone-coordinator/src/db/beacon-trust.ts:47-58`); the route maps it to **403** (`routes/beacons.ts:89-96`) → helper throws at `pre-approval-redeem.ts:75-80`. Happens if `beacon-identity.json` was regenerated while the old `ambicatus` row survived. Fix would be `DELETE /api/beacons/trust/<id>` (`routes/beacons.ts:288`); `--approve-beacon` does not help.
4. **Expired token** (30-day TTL, `drone-swarm-common/src/pre-approval.ts:5`) → 410.
5. **Token already burned** → 409 (`routes/pre-approval-tokens.ts:88-95`). NB: the beacon does **not** exit after redemption, so if the flag is ever put into the systemd unit the beacon will crash-loop forever after the first success.

## Existing coordinator record: what it does and does not break

- Matching public key → re-registration is safe; the UPDATE touches only host/port/tls_fingerprint/fingerprint_confirmed_at/updated_at (`db/beacon-trust.ts:59-95`). Status and key are preserved. **`name` is not updated**, so `--name "Laptop: ambicatus"` will not repair a stale display name.
- **Already `approved`** → redemption still returns 200 and still **burns** the token; `approveBeaconById` no-ops because of `WHERE ... status = 'pending' AND fingerprint_confirmed_at IS NOT NULL` (`db/beacon-trust.ts:173-186`), and the route ignores its result (`routes/pre-approval-tokens.ts:96-97`). Burns a bearer credential for nothing.
- **`rejected`** → same silent path: token burns, row stays rejected, and `drone-beacon/src/index.ts:502-560` has branches only for `approved` and `pending`, so the beacon logs nothing at all.

## Contract mismatch worth noting

`redeemPreApprovalToken` registers an **extension** node: `extension: { protocolVersion: EXTENSION_PROTOCOL_VERSION }`, `host: opts.host ?? '127.0.0.1'`, `fingerprintConfirmed: false`, and no `spawnRoots`/`defaultSpawnRoot` (`drone-swarm-common/src/pre-approval-redeem.ts:61-74`). The beacon is not an extension, and its own `coordinatorClient.registerBeacon` (`drone-beacon/src/coordinator-client.ts:213-243`) sends the roots and a real `fingerprintConfirmed`. Both happen on every start (redeem first, then register).

## Not a missing-flag problem

The flag set in the user's command is complete for the token path (`--coordinator-host/-port/-https`, `--config-dir`, `--config-file`, `--id`, `--name`, `--pre-approval-token-path`). The gap is error handling + the one-shot assumption, not a flag. Two caveats: `~` in the token path is only expanded by a shell, not by systemd (use `%h`), and the systemd unit has no `--pre-approval-token-path` at all.

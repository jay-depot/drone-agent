---
key: plan-extension-client-cert-renewal
tags:
  - plan
  - swarm-ca
  - extension
  - tls
  - adr-317
  - feat-extension-cert-renewal
created: 2026-12-10T20:11:27.075Z
updated: 2026-12-10T20:47:45.692Z
---

# Plan: Extension client-cert renewal loop (ADR 317 follow-up)

Status: READY FOR EXECUTION. Mechanical follow-up to ADR 317 (Swarm CA). No grilling needed — every decision follows repo precedent. Closes the one open code gap ADR 317 recorded.
Branch: `feat/extension-cert-renewal`, cut from `feat/swarm-ca` (consumes ADR 317 code: the issue endpoint, `loadOrIssueClientCert`, `createClientCertEnrollment`). If `feat/swarm-ca` merges first, cut from its merge target instead.

## 1. Summary

ADR 317 gave extensions a CA-issued client cert at redemption but no renewal: `createExtensionNode` loads the cert once (`drone-swarm-common/src/extension-server.ts:154`, `loadFreshClientCert`) and an expired cert silently degrades the reverse channel to the legacy RSA identity (`:292-293`) until restart. This plan gives the extension the same renewal loop the beacon got (`drone-beacon/src/client-cert-enrollment.ts`) by generalizing that loop into `drone-swarm-common` and wiring it into `createExtensionNode`. All extension binaries (`mcp-swarm`, `drone-gateway`, `drone-swarm-project`, any SDK consumer) inherit without their own changes.

## 2. Decisions (precedent-backed, no new design)

- **D1 — The loop moves to the SDK.** Extract `createClientCertEnrollment` from `drone-beacon/src/client-cert-enrollment.ts` into `drone-swarm-common/src/client-cert-enrollment.ts`. The beacon's copy is already generic (configDir / nodeId / identity / issue-fn / holder / onEnrolled); only its logger import is beacon-specific — the shared package's `logger.ts` replaces it. The beacon imports from the shared package; behavior unchanged. Rationale: repo DRY standard, and the extension needs the identical schedule (60 s retry while unenrolled, `min(span/4, 1 h)` renewal).
- **D2 — Renewal presents via mutation, not a forced reconnect.** The renewal pass mutates the identity holder; the next `connect()` presents the new cert. No forced WS cycle. Rationale (beacon precedent + TLS mechanics): a client cert is validated only at handshake, and renewal at half-life guarantees a valid cert is always cached before the presented one expires — a stable connection never presents an expired cert and never needs churn.
- **D3 — Both presentation paths get the holder.** The WS options (`:292-293`) AND the HTTP identity passed to `createCoordinatorFetch` (registration, bundle uploads) read one mutable `{certPem, keyPem}` holder, seeded `loadFreshClientCert(opts.dataDir) ?? tlsIdentity` fields. ADR 317 step 9 widened these params to the structural type and `createPinnedFetch` reads `certPem`/`keyPem` per request (`coordinator-fetch.ts:64-65/98-99`), so mutation is visible with no re-wiring. EXECUTION NOTE: verify `createCoordinatorFetch`'s identity param is the widened structural type; if it still demands full `TlsIdentity`, widen it here (one-line type change, the step-9 pattern).
- **D4 — The issue call is the identity-signed endpoint, unchanged.** `issue(csrPem)` = POST `/api/beacons/trust/issue` through the pinned `cfetch`, body `{nodeId: opts.id, timestamp: Date.now(), csrPem, sig}` where `sig = signBeaconPayload(identity.privateKeyPem, \`${opts.id}:${timestamp}:${csrPem}\`)`. Non-2xx (403 NODE_NOT_APPROVED for a pending row, 404 unregistered, coordinator down) → undefined → the loop's fail-soft path. No token involved.
- **D5 — Noise guard.** A never-approved remote extension must not warn every 60 s forever: log the not-approved state once per contiguous failure streak (the `policyCloseLogged` pattern at `:354`), downgraded to debug afterwards; reset the once-flag on success.
- **D6 — stop() clears the renewal timer** beside `reconnectTimer`/`registerTimer` (`:482-487`).

## 3. Steps

**Step 1 — Extract the enrollment loop (coder).** New `drone-swarm-common/src/client-cert-enrollment.ts`: move `createClientCertEnrollment` + its option/result interfaces verbatim from `drone-beacon/src/client-cert-enrollment.ts`; swap the beacon logger import for the shared package logger; export from `drone-swarm-common/src/index.ts`. Beacon: delete the local module, import from `drone-swarm-common` (grep for other importers first; add a re-export shim only if one exists). The shared module's constants move with it (`RETRY_DELAY_MS` 60 000, `MAX_RENEWAL_DELAY_MS` 3 600 000).
Test: `drone-beacon/test/client-cert-enrollment.test.ts` keeps passing with only import paths changed (it mocks the issue fn, not the logger). Bite: any behavior change fails this file.

**Step 2 — Wire the extension renewal (coder).** In `extension-server.ts`:

- Reorder: load `clientCert` BEFORE building `cfetch`; build `const clientIdentity = { certPem: clientCert?.certPem ?? tlsIdentity.certPem, keyPem: clientCert?.keyPem ?? tlsIdentity.keyPem }`; pass `clientIdentity` to `createCoordinatorFetch` (D3) and use it in the WS options in place of the `clientCert ?? tlsIdentity` ternary.
- Create the enrollment: `issue` per D4, `holder: clientIdentity`, `configDir: opts.dataDir`, `nodeId: opts.id`, `identity`.
- `enrollment.start()` only when `opts.coordinatorUrl` starts with `https:` (mirror the certless guard — on plain HTTP there is nothing to present; ADR 317 D12 posture).
- `stop()` calls `enrollment.stop()` (D6).
- Update the now-false comment at `:152-154` ("Extensions do not renew — re-issuance happens on restart").

**Step 3 — Tests (coder).** Extend `drone-swarm-common/test/extension-server.test.ts` (it already has a `FakeWebSocket` capturing constructor args and mocks `createCoordinatorFetch` via `fetchArgs` — extend the mock to also expose the captured identity argument so holder mutation is assertable):

1. Enrollment payload correctness: nodeId, timestamp within skew, csrPem parses, `sig` verifies against the identity public key (`verifyBeaconSignature`).
2. On successful issue, the next `connect()` presents the new certPem (`FakeWebSocket.args` cert field changed after a renewal pass + reconnect).
3. Fail-soft: issue failure keeps the old cert presented; expired cache + failure → RSA fallback (existing behavior, now via the holder).
4. Legacy upgrade: an extension with NO cache (pre-317 install) enrolls on the timer without restart — holder mutates from RSA to CA cert.
5. Schedule: unenrolled → next pass ≤ 60 s; holding → ≤ max(span/4, 1 h) (fake timers, mirroring the beacon test).
6. `stop()` clears the timer (no further passes).
7. Noise guard: repeated not-approved failures warn once, then go quiet; a success resets the guard.
   Bite checks: remove the holder mutation → test 2 fails; remove `enrollment.stop()` → test 6 fails; remove the guard → test 7 fails.

**Step 4 — Docs (coder).** `docs/agents/swarm-extensions.md`: replace the long-lived-extension caveat with the renewal loop (schedule, fail-soft, both paths). `docs/adr/317-swarm-ca-node-identity.md`: amend the extension paragraph — the renewal loop is implemented; delete the "extension renewal loop" line from Out of scope. ADR 258 untouched.

**Step 5 — Reviewer sweep (reviewer).** Greps: no new `rejectUnauthorized: false`; no shell-string openssl; the issue call goes through `cfetch` (pinned), never bare fetch; no dead beacon copy of the loop remains; the stale `:152-154` comment is gone. No ADR 316/317 regression (token `tlsCertPem` field, `coordinator-trust.json` shape, beacon enrollment untouched).

**Step 6 — Final validation (tester).** Run section 5 in order; record results in a completion summary appended to this memory; then the plan is retired into the wiki per the standard ingest flow.

## 4. Out of scope

Session-scoped/RAM-only keys (the C plan) · CA-only enforcement / `tls_fingerprint` deletion (the D plan) · coordinator-managed beacon · landing/changesets (the A step, user decision pending).

## 5. Validation criteria

1. LSP: zero diagnostics on every touched file — run `pnpm -r run build` FIRST (dependent packages resolve types from dist/; stale diagnostics otherwise mislead).
2. `pnpm typecheck` exit 0.
3. `pnpm -r run build` exit 0.
4. `pnpm run lint` exit 0 (eslint + prettier; re-read files after prettier).
5. `pnpm test` green (full suite), including the moved enrollment suite and the extended extension-server suite.
6. Greps per step 5 clean.
7. Every named bite check proved by reverting the source change and watching the named test fail.

## 6. Completion summary (executed 2026-12-10, branch feat/extension-cert-renewal)

All six steps executed; all seven validation criteria met.

- Step 1: `createClientCertEnrollment` moved verbatim to `drone-swarm-common/src/client-cert-enrollment.ts` (logger import swapped; log line generalized); barrel export added; beacon source and test import from the shared package; the local beacon copy was deleted (single importer, no shim). Beacon suite 596/596 green with only the import path changed.
- Step 2: `extension-server.ts` — a `clientIdentity` holder (seeded from `loadFreshClientCert` ?? the legacy RSA identity) feeds BOTH `createCoordinatorFetch` (identity param is already the structural `{certPem,keyPem}`; per-request read, so D3 needed no widening) and the WS options; enrollment is created only for an `https:` coordinator URL; the issue call follows D4 through `cfetch`; `stop()` calls `enrollment.stop()`. D5 landed as an opt-in `reportIssueFailure` callback on `loadOrIssueClientCert` (default = warn per failure, so beacon behavior is unchanged), threaded through the loop; the extension supplies the once-per-contiguous-streak guard (warn once, then debug; reset on a 2xx issue response).
- Step 3: 8 integration tests in `drone-swarm-common/test/extension-server.test.ts` (issue payload correctness incl. `verifyBeaconSignature`, renewed cert presents on the next socket, fail-soft keep-old-cert, legacy no-cache enrollment without restart, 60 s retry cadence, holding cadence, stop() clears, noise guard with success reset). Bite checks proved by reverting source: holder mutation → renewal test fails; `enrollment?.stop()` → stop test fails (the original single-advance stop assertion was VACUOUS and was rewritten as a bounded advance loop with real-time yields); guard bypass → warns test fails (3 warns vs 1). The min(span/4,1h) schedule math stays covered by the moved beacon suite against the same shared module.
- Step 4: `swarm-extensions.md` long-lived-extension caveat replaced with the renewal-loop section; ADR 317 D12 extended with the shared-loop sentence, the "Extensions do not renew" consequence flipped, the out-of-scope line deleted, and the rotation-drill wording updated to "extension renewal timer".
- Step 5: greps clean — the only remaining `rejectUnauthorized: false` is the coordinator primary-port server flag the plan keeps; no dead beacon copy; the issue call goes through the pinned `cfetch`; no new shell-out openssl (only the pre-existing explicit-argv `execFileAsync`).
- Step 6: `pnpm -r run build` 0, `pnpm typecheck` 0, `pnpm run lint` 0, `pnpm test` 5191 passed / 19 skipped / 0 failed.

Test-infra note for future work: the enrollment CSR's openssl spawn is stubbed via `vi.mock('node:child_process')` (discriminated by the `drone-csr-` tmpdir) because real async work inside timer callbacks races fake-time advances; real CSR minting remains covered by `client-cert.test.ts`. A vi.mock partial of the module itself would NOT have intercepted the intra-module call.
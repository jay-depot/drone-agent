DEFECT: D10 / D10-beacon-cert
PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619 (branch fix/tui-markdown-tables)
CLAIM: a beacon presents a self-signed `CN=localhost` cert, so every coordinator call 401s.
SOURCE: wiki `beacon-presents-self-signed-localhost-cert` (2026-12-21)
CLAIM DATE: 2026-12-21
ANCHOR: drone-swarm-common/src/tls.ts (`loadOrCreateTlsIdentity` :115, `generateTlsCertificateWithOpenssl` :50); drone-beacon/src/index.ts:479-487 (client-cert wiring); drone-swarm-common/src/coordinator-fetch.ts:54-74 (presentation)
INSTRUMENT:
(CODE) read the beacon's cert path: which cert it _generates_ vs which it _presents_ on coordinator calls.
(LIVE) `openssl x509 -in ~/.drone-beacon/beacon-cert.pem -noout -subject -issuer` and `-noout -text | head -40`; same for `~/.drone-beacon/node-client-cert.pem`; `cat ~/.drone-beacon/config.json`; `ps aux | grep drone-beacon`. (Re-derived here — not copied from the orchestrator.)
READING:
The cert the beacon GENERATES is self-signed CN=localhost: - drone-swarm-common/src/tls.ts:50-82 `generateTlsCertificateWithOpenssl(configDir, commonName='localhost')` runs
`openssl req -x509 -newkey rsa:2048 ... -subj /CN=${commonName} -addext subjectAltName=DNS:localhost,IP:127.0.0.1`. - tls.ts:116-135 `loadOrCreateTlsIdentity` writes `<configDir>/beacon-cert.pem` / `beacon-key.pem` and REUSES an existing file without checking its issuer. - LIVE: `openssl x509 -in ~/.drone-beacon/beacon-cert.pem -noout -subject -issuer` ->
`subject=CN=localhost`
`issuer=CN=localhost`
(Self-signed: subject == issuer. `-text` shows SAN `DNS:localhost, IP:127.0.0.1`, `CA:TRUE`, serial 56:b5:a2:..., valid 2026-06-29..2027-06-29.)
BUT that is NOT the certificate the running beacon presents to the coordinator: - drone-beacon/src/index.ts:472-487: over HTTPS the beacon builds
`sessionKeyHolder = config.coordinatorUseHttps ? createSessionKeyHolder({ nodeId: beaconId, identity, issue: ... }) : undefined;`
and passes `clientCert: sessionKeyHolder?.current` (the RAM-only session key) into the coordinator client options (:479-487). - drone-beacon/src/coordinator-client.ts:177-180: `createCoordinatorFetch(baseUrl, expectedCertPem, options.clientCert ?? options.tlsIdentity, ...)` — the session cert wins over `tlsIdentity` (which is the CN=localhost `beacon-cert.pem`). - drone-swarm-common/src/coordinator-fetch.ts:71-74: presents `o.cert`/`o.key` only when `tlsIdentity.certPem && tlsIdentity.keyPem` are set; the holder is empty until issuance (index.ts:511-514 `await sessionKeyHolder.start()` runs before registration). - ADR 333 D5 (`docs/adr/333-ram-only-session-keys.md:47,96`): "Retire `node-client-cert.pem`. The session key is the sole wire credential." The session cert is CA-issued (coordinator signs the CSR, `POST /api/beacons/trust/issue`). - The beacon's own `OPEN` finding from the wiki (a stale on-disk `node-client-cert.pem`) is itself now CA-issued on this host:
LIVE `openssl x509 -in ~/.drone-beacon/node-client-cert.pem -noout -subject -issuer` ->
`subject=CN=ambicatus`
`issuer=CN=drone-swarm-ca`
i.e. CA-issued, CN = the node id — exactly what `resolveCertNodeId` needs. - LIVE: the running process (PID 92728, `--coordinator-host ambiorix --coordinator-port 3456 --coordinator-https --id ambicatus --name "Laptop: ambicatus"`) was started with `--coordinator-https`, so the session-key path above is the active one, not `beacon-cert.pem`.
The self-signed `beacon-cert.pem` is still load-bearing for a DIFFERENT purpose: it is the beacon's HTTPS _server_ cert (index.ts:552-560 `getTlsOptions(tlsIdentity)`) and the cert the spawner hands agents via `--beacon-cert-path` (index.ts:415). The coordinator 401 path does not use it.

VERDICT: CHANGED-SHAPE
New anchor: drone-beacon/src/index.ts:479-487 (client cert = `sessionKeyHolder?.current`), drone-swarm-common/src/coordinator-fetch.ts:71-74 (presentation), ADR 333 D5 (retire node-client-cert.pem). The claim's premise ("the beacon presents a self-signed CN=localhost cert to the coordinator") no longer holds: on an HTTPS coordinator link the beacon presents a RAM-only CA-issued session key. For the 401-on-coordinator-calls path specifically, this is effectively FIXED by ADR 333 (the wiki's own suggested fix #1 — a stale pre-CA cert — is moot because `beacon-cert.pem` is no longer presented to the coordinator at all).
EVIDENCE: drone-swarm-common/src/tls.ts:79-81 (`/CN=${commonName}`, `subjectAltName=DNS:localhost,IP:127.0.0.1`); LIVE `subject=CN=localhost issuer=CN=localhost` for `beacon-cert.pem`; drone-beacon/src/index.ts:479-487 (`clientCert: sessionKeyHolder?.current`); drone-beacon/src/coordinator-client.ts:180 (`options.clientCert ?? options.tlsIdentity`); drone-swarm-common/src/coordinator-fetch.ts:71-74; LIVE `subject=CN=ambicatus issuer=CN=drone-swarm-ca` for `node-client-cert.pem`; docs/adr/333-ram-only-session-keys.md:47 (D5).
FIX INPUTS:

- `beacon-cert.pem` (self-signed, CN=localhost) is still generated and reused (ADR 314 D4 keeps the SAN). It serves the beacon's own HTTPS server and the `--beacon-cert-path` handed to spawned agents. It must NOT be presented to the coordinator.
- Coordinator 401 diagnosis should look for the _session/identity_ cert (CA-issued, CN=<nodeId>), not `beacon-cert.pem`. If a host still presents a CN=localhost cert to the coordinator, the cause is a pre-ADR-333 binary or a `--no-coordinator-https` fallback, not this file.
- ADRs read: 314 (beacon identity persistence — SAN/D4 keeps DNS:localhost), 316 (TLS pinning via CA), 317 (swarm CA node identity), 332 (CA-only identity), 333 (RAM-only session keys — retires node-client-cert.pem). ADR 333 is the one that changes this mechanism.
  NOTES: The wiki's `remoteAddress`-based misattribution warning (the openhabian host) is about a DIFFERENT host. On THIS host (ambicatus) the coordinator-facing credential is CA-issued. The wiki fields `commonName:"localhost"` / `commonNameRegistered:false` in its quoted 401 were from openhabian, not regenerated here. The live check I could not do read-only is an end-to-end coordinator round-trip (the coordinator is a remote host); the session-key presentation is proven by code + the presence of a CA-issued `node-client-cert.pem` + the `--coordinator-https` process flags, not by capturing a live handshake.

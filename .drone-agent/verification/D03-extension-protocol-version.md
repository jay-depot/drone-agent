PINNED COMMIT: 973128c0e8a4b7b24897cbeb69305f0f19421619

DEFECT: D3 / D03-extension-protocol-version
CLAIM: The extension protocolVersion is compared by exact equality in two
gates; the WS manifest gate drops the manifest and sends NOTHING
back; the node stays connected as a plain beacon.
SOURCE: vault bugs.md BUG-003 (~/Obsidian/drone-agent-project/bugs.md)
CLAIM DATE: bugs.md committed 2026-12-30 (git dir), source post 2026-12-30
ANCHOR: drone-coordinator/src/beacon-ws.ts:147 (handleManifestFrame);
drone-coordinator/src/routes/beacons.ts:111 (POST /beacons);
drone-core/src/extension-types.ts:12 (EXTENSION_PROTOCOL_VERSION);
client: drone-swarm-common/src/extension-server.ts:215,363
INSTRUMENT: (a) awk NR 144-170 of beacon-ws.ts; (b) awk NR 100-125 of
routes/beacons.ts; (c) grep EXTENSION_PROTOCOL_VERSION/minProtocol/
negotiate in drone-core + repo src; (d) read extension-server.ts
msg dispatch (NR 363-440) to confirm no inbound error handler.
READING: Gate 1 (WS manifest), beacon-ws.ts:147
`  if (manifest.protocolVersion !== EXTENSION_PROTOCOL_VERSION) {`
:148 logger.warn(`Rejecting manifest from ${beaconId}: protocolVersion
               ${manifest.protocolVersion} != ${EXTENSION_PROTOCOL_VERSION}`); :151 `return;`
-> strict `!==`, log via logger.warn, early `return`. No `conn.ws.send`,
no `socket.close`, no error frame in the branch.
Gate 2 (HTTP register), routes/beacons.ts:111
`          request.body.extension.protocolVersion !== EXTENSION_PROTOCOL_VERSION`
-> :113 `return reply.code(400).send({ error: 'Unsupported extension
               protocol version: ${...}' })` (strict `!==`, DOES answer the node).
Constant, drone-core/src/extension-types.ts:12
`export const EXTENSION_PROTOCOL_VERSION = 1;` (single scalar, no range).
Client, extension-server.ts:363 `send({ type: 'manifest', ...manifest });`
on socket open; inbound dispatch NR 368-440 handles only
`command | injectResult | event` — no `error` branch, so a rejected
manifest produces no client-visible signal; `admitted` stays false.
Search for `minProtocol|negotiate|protocolVersionRange|supportedVersions`
in drone-core + package src: no extension-protocol hits (only MCP
client.ts and unrelated node_modules). No negotiation, no range.
VERDICT: CONFIRMED-OPEN
EVIDENCE: drone-coordinator/src/beacon-ws.ts:147-151 (strict `!==`, warn + bare
`return`, no send/close); drone-core/src/extension-types.ts:8-12
("a mismatch is logged and rejected (no negotiation in v0)");
drone-swarm-common/src/extension-server.ts:363,373-377 (manifest out,
no error handler inbound; admission only via an `event` frame).
FIX INPUTS: (1) Two exact-equality gates: beacon-ws.ts:147 and routes/beacons.ts:111.
(2) The WS gate is silent — it must send an error frame or close the
socket with a dedicated code so the node stops retrying blind.
(3) No `minProtocol`/version-range constant exists; extension-types.ts
holds only the single scalar EXTENSION_PROTOCOL_VERSION = 1.
(4) The node's only admission signal is a coordinator `event` frame
(extension-server.ts:373); a mismatch leaves `admitted` false.
(5) `extension-ws.test.ts` covers the coordinator half (manifest
dropped) but no test asserts any signal travelling BACK to the node.
NOTES: The HTTP gate is NOT silent (400 + body); the "sends NOTHING back"
half of the claim applies ONLY to the WS manifest gate, exactly as
the source states. Both comparisons are strict `!==`. The design
comment at extension-types.ts:8-10 concedes "no negotiation in v0".

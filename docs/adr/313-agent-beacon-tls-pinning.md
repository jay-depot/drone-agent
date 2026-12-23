---
tags: [decision, adr, networking, tls, swarm]
related: [122-beacon-coordinator-tofu-pin.md, 302-https-default-unification.md]
---

# 313 — Agent-to-beacon TLS trust

**Status**: Implemented

> **UPDATED by [316-tls-pinning-via-ca](316-tls-pinning-via-ca.md)**: The agent→beacon pin now uses `ca: <beacon leaf PEM>` instead of the fingerprint mechanism, and the `beacon-tls-fingerprint.json` TOFU store and `pinWsUpgrade` helper are deleted. D2, D3, and the WebSocket pin details below are historical.

## Context

The agent talks to the beacon over plain `fetch()` and plain `new WebSocket()`.
The beacon serves a self-signed TLS certificate (ADR 122 established the same
for the coordinator). A self-signed HTTPS beacon is rejected by Node's default
CA validation, so the agent could not use an HTTPS beacon at all.

The beacon's certificate is stable across runs: `loadOrCreateTlsIdentity` reuses
`beacon-cert.pem` when it is present, and its SHA-256 fingerprint is already
computed. The beacon also pins the coordinator by fingerprint (ADR 122), so the
mechanism exists; the agent just did not use it.

A second defect blocked the WebSocket half: the agent used Node's **global**
`WebSocket` (the undici WHATWG implementation). Its constructor takes one
argument — the second is a _subprotocol_, not a TLS options object — so TLS
options passed to it are silently ignored. Pinning the beacon socket required a
different library.

## Decision

**D1 — Fingerprint pinning, not CA validation.** The agent pins the beacon's
SHA-256 certificate fingerprint. `rejectUnauthorized` is false (CA validation is
inapplicable to a self-signed certificate); the fingerprint check is the MITM
defence. This is the ADR 122 mechanism.

**D2 — The pin source depends on locality.** When the beacon host is loopback
(`localhost`, `127.0.0.1`, `::1`), the agent reads the beacon's certificate file
directly (`swarm.beaconCertPath`, default `~/.drone-beacon/beacon-cert.pem`) and
pins its fingerprint — an exact, zero-ceremony verification. When the beacon is
remote, the agent uses trust-on-first-use: the first observed fingerprint is
stored in `~/.drone-agent/beacon-tls-fingerprint.json` (mode 0600) and later
connections are verified against it.

**D3 — One shared pin helper.** The pinning logic lives in
`createPinnedFetch` (`drone-swarm-common/src/coordinator-fetch.ts`).
`createCoordinatorFetch` is a thin wrapper over it, so the beacon→coordinator
and agent→beacon paths share one rule. `pinWsUpgrade` is the matching WebSocket
helper: it hooks the `upgrade` event, reads `getPeerCertificate().fingerprint256`
from the raw socket, and destroys the socket on a mismatch (the same pattern
`extension-server.ts` uses).

**D4 — The agent uses the `ws` library for the beacon socket.** The global
WHATWG `WebSocket` cannot carry TLS options (see Context). `drone-agent` gains
`ws` and `@types/ws` as dependencies. The global WebSocket is not used for the
beacon socket.

**D5 — Plain HTTP is unchanged.** Over `http://` there is no certificate to pin,
so the agent uses the native `fetch` and the unmodified WebSocket. Pinning only
applies when `swarm.beaconUseHttps` is true.

**D6 — The certificate SAN is not used.** Pinning ignores the SAN, so the
beacon's `subjectAltName=DNS:localhost,IP:127.0.0.1` needs no change. A CA-based
path would require the SAN to carry the beacon host; this decision does not take
that path.

**D7 — CLI-over-config precedence for the beacon keys.** A CLI flag wins over
the config file for `beaconHost`, `beaconPort`, `beaconUseHttps`, and
`beaconCertPath` (see ADR 315).

## Consequences

- An agent with `swarm.beaconUseHttps: true` and a loopback beacon connects with
  an exact pin and no TOFU warning.
- A remote HTTPS beacon works via TOFU; the first connection is accepted and the
  observed fingerprint is stored.
- A wrong pin refuses the connection with a mismatch error on both the HTTP and
  the WebSocket paths.
- The bootstrap knowledge base and playbooks can now describe an HTTPS beacon.

## Related

- [122-beacon-coordinator-tofu-pin](122-beacon-coordinator-tofu-pin.md)
- [302-https-default-unification](302-https-default-unification.md)

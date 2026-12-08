---
key: plan-seed-networking-edge-cases
tags:
  - plan-seed
  - beta
  - networking
  - tls
  - swarm
created: 2026-12-05T19:06:04.339Z
updated: 2026-12-08T22:49:56.262Z
---

# Plan Seed: Networking Edge Cases

## Status

PARTLY DONE (2026-12-08). Items 1, 2, and 3 are DONE (ADR 302, plan `plan-ws7-https-defaults-and-premount`): the beacon defaults to HTTPS on port 3456, a shared constant (`drone-swarm-common/src/coordinator-defaults.ts`) holds both defaults, and the `useHttps` config key is deleted. Items 4, 5, 7, 8, and 10 stay open for a follow-up plan. Item 6 is confirmed as designed (do not change). Item 9 is done (ADR 175).

## Goal

Fix the obvious networking edge cases before the beta. A new user who stands up a beacon and a coordinator must get a working connection.

## Why

A read-only audit found ten edge cases. The first one breaks a default install. The others break specific setups.

## The ten items

### Item 1 — HTTPS default mismatch (BLOCKS A DEFAULT INSTALL)

- The coordinator defaults to HTTPS on (`drone-coordinator/src/index.ts:126`, `useHttps: true`).
- The beacon dials the coordinator over HTTP by default (`drone-beacon/src/index.ts:152`, `coordinatorUseHttps` is off unless `COORDINATOR_HTTPS=true`).
- Result: the beacon cannot connect. It logs "Running in offline mode".

**Decision needed:** one rule for the outbound HTTPS setting. Options:

- (A) Default the beacon's outbound HTTPS to match the coordinator's default (on).
- (B) Derive the outbound setting from a shared config rule.
- (C) Make the coordinator's HTTPS default off, matching the beacon.

This item is roadmap item 3.8. It is IN scope for the beta.

### Item 2 — The `useHttps` config key does nothing

- The key is declared and allowlisted in `drone-swarm-common/src/config-file.ts` (lines 111, 127, 384).
- No code reads it. A user who writes it gets a silent no-op.

**Decision needed:** read the key in both servers, or remove it from the allowlist.

### Item 3 — Beacon default coordinator port is wrong

- The beacon uses port 3458 (`drone-beacon/src/index.ts:259-261`).
- The coordinator listens on port 3456 (`drone-coordinator/src/index.ts:73`).

**No decision needed.** Change the beacon default to 3456.

### Item 4 — Beacon HTTPS breaks spawning

- The spawner passes no HTTPS flag (`drone-swarm-common/src/spawner.ts:118-131`).
- `getBeaconUrl()` always returns `http://` (`drone-beacon/src/routes/context.ts:71`).

**No decision needed.** Pass the scheme through. Make `getBeaconUrl` scheme-aware.

### Item 5 — Agent-to-beacon has no TLS trust

- The swarm plugin uses plain `fetch()` and `new WebSocket()` with no CA and no pin.
- A self-signed HTTPS beacon is rejected by Node.

**Decision needed:** how the agent trusts the beacon. Options: a pinned fingerprint, a CA file, or `NODE_EXTRA_CA_CERTS`. Look at how the beacon pins the coordinator (`createCoordinatorFetch`) for a model.

### Item 6 — Loopback defaults in two packages

- `drone-swarm-project` defaults to `http://127.0.0.1:8080` (`src/config.ts:52`).
- `mcp-swarm` defaults to `http://127.0.0.1:8080` (`src/index.ts:46`).
- Port 8080 is the coordinator web port on loopback. It needs the web token.

**Decision needed:** the correct default URL and how the token is supplied.

### Item 7 — No timeout on beacon-to-coordinator HTTP

- The client passes no timeout (`drone-beacon/src/coordinator-client.ts:243-249`).

**No decision needed.** Pass a bounded timeout. The extension node uses 15 seconds.

### Item 8 — Beacon reverse-channel WebSocket does not pin the coordinator cert

- `drone-beacon/src/coordinator-ws.ts:74-80` uses `rejectUnauthorized: false` with no pin.
- The extension node pins on upgrade (`drone-swarm-common/src/extension-server.ts:325-343`).

**No decision needed.** Add the same pin check.

### Item 9 — Beacon WebSocket rejects non-RFC1918 agents

- `enforceLocalOnly` (`drone-beacon/src/index.ts:568`, guard `ws-server.ts:34-52`) accepts loopback and RFC1918 only.
- An agent on Tailscale CGNAT or a public IP is rejected.

**Decision needed:** document the boundary, or make it configurable.

### Item 10 — Beacon identity churn on first run

- The beacon id defaults to `beacon-${Date.now()}` (`drone-beacon/src/index.ts:134`).
- Each run makes a new keypair. The old keypair is ignored.
- The certificate SAN covers only `localhost` and `127.0.0.1` (`drone-swarm-common/src/tls.ts:57`).

**Decision needed:** persist a generated id on first run. Decide the certificate SAN policy.

## Open questions

1. Item 1: which option (A, B, or C)?
2. Item 2: read the key, or remove it?
3. Item 5: which trust model for the agent-to-beacon path?
4. Item 6: which default URL and token path?
5. Item 9: document, or make configurable?
6. Item 10: the id persistence rule and the SAN policy.
7. Do items 3, 4, 7, 8 become one plan, and items 1, 2, 5, 6, 9, 10 another?

## Related

- The `roadmap` memory, Workstream 5.
- Wiki page `swarm-memory-pipeline` — the coordinator URL is now `DRONE_COORDINATOR_WEB_URL`. This is a live bug in the memory-ingest scripts. See `plan-seed-memory-ingest-install-tool`.

---

key: plan-seed-networking-edge-cases
tags:

- plan-seed
- beta
- networking
- tls
- swarm
  created: 2026-12-05T19:06:04.339Z
  updated: 2026-12-05T19:06:04.339Z

---

# Plan Seed: Networking Edge Cases

## Status

SEED. Not ready for hand-off. Some items need a design decision first.

## Goal

Fix the obvious networking edge cases before the beta. A new user who stands up a beacon and a coordinator must get a working connection.

## Why

A read-only audit found ten edge cases. The first one breaks a default install. The others break specific setups.

## The ten items

### Item 1 — HTTPS default mismatch (BLOCKS A DEFAULT INSTALL)

- The coordinator defaults to HTTPS on (`drone-coordinator/src/index.ts:126`, `useHttps: true`).
- The beacon dials the coordinator over HTTP by default (`drone-beacon/src/index.ts:152`, `coordinatorUseHttps` is off unless `COORDINATOR_HTTPS=true`).
- Result: the beacon cannot connect. It logs "Running in offline mode".

**Decision needed:** one rule for the outbound HTTPS setting. Options:

- (A) Default the beacon's outbound HTTPS to match the coordinator's default (on).
- (B) Derive the outbound setting from a shared config rule.
- (C) Make the coordinator's HTTPS default off, matching the beacon.

This item is roadmap item 3.8. It is IN scope for the beta.

### Item 2 — The `useHttps` config key does nothing

- The key is declared and allowlisted in `drone-swarm-common/src/config-file.ts` (lines 111, 127, 384).
- No code reads it. A user who writes it gets a silent no-op.

**Decision needed:** read the key in both servers, or remove it from the allowlist.

### Item 3 — Beacon default coordinator port is wrong

- The beacon uses port 3458 (`drone-beacon/src/index.ts:259-261`).
- The coordinator listens on port 3456 (`drone-coordinator/src/index.ts:73`).

**No decision needed.** Change the beacon default to 3456.

### Item 4 — Beacon HTTPS breaks spawning

- The spawner passes no HTTPS flag (`drone-swarm-common/src/spawner.ts:118-131`).
- `getBeaconUrl()` always returns `http://` (`drone-beacon/src/routes/context.ts:71`).

**No decision needed.** Pass the scheme through. Make `getBeaconUrl` scheme-aware.

### Item 5 — Agent-to-beacon has no TLS trust

- The swarm plugin uses plain `fetch()` and `new WebSocket()` with no CA and no pin.
- A self-signed HTTPS beacon is rejected by Node.

**Decision needed:** how the agent trusts the beacon. Options: a pinned fingerprint, a CA file, or `NODE_EXTRA_CA_CERTS`. Look at how the beacon pins the coordinator (`createCoordinatorFetch`) for a model.

### Item 6 — Loopback defaults in two packages

- `drone-swarm-project` defaults to `http://127.0.0.1:8080` (`src/config.ts:52`).
- `mcp-swarm` defaults to `http://127.0.0.1:8080` (`src/index.ts:46`).
- Port 8080 is the coordinator web port on loopback. It needs the web token.

**Decision needed:** the correct default URL and how the token is supplied.

### Item 7 — No timeout on beacon-to-coordinator HTTP

- The client passes no timeout (`drone-beacon/src/coordinator-client.ts:243-249`).

**No decision needed.** Pass a bounded timeout. The extension node uses 15 seconds.

### Item 8 — Beacon reverse-channel WebSocket does not pin the coordinator cert

- `drone-beacon/src/coordinator-ws.ts:74-80` uses `rejectUnauthorized: false` with no pin.
- The extension node pins on upgrade (`drone-swarm-common/src/extension-server.ts:325-343`).

**No decision needed.** Add the same pin check.

### Item 9 — Beacon WebSocket rejects non-RFC1918 agents

- `enforceLocalOnly` (`drone-beacon/src/index.ts:568`, guard `ws-server.ts:34-52`) accepts loopback and RFC1918 only.
- An agent on Tailscale CGNAT or a public IP is rejected.

**Decision needed:** document the boundary, or make it configurable.

### Item 10 — Beacon identity churn on first run

- The beacon id defaults to `beacon-${Date.now()}` (`drone-beacon/src/index.ts:134`).
- Each run makes a new keypair. The old keypair is ignored.
- The certificate SAN covers only `localhost` and `127.0.0.1` (`drone-swarm-common/src/tls.ts:57`).

**Decision needed:** persist a generated id on first run. Decide the certificate SAN policy.

## Open questions

1. Item 1: which option (A, B, or C)?
2. Item 2: read the key, or remove it?
3. Item 5: which trust model for the agent-to-beacon path?
4. Item 6: which default URL and token path?
5. Item 9: document, or make configurable?
6. Item 10: the id persistence rule and the SAN policy.
7. Do items 3, 4, 7, 8 become one plan, and items 1, 2, 5, 6, 9, 10 another?

## Related

- The `roadmap` memory, Workstream 5.
- Wiki page `swarm-memory-pipeline` — the coordinator URL is now `DRONE_COORDINATOR_WEB_URL`. This is a live bug in the memory-ingest scripts. See `plan-seed-memory-ingest-install-tool`.

---
key: plan-ws8-drop-tls-fingerprint
tags:
  - plan
  - ws8
  - tls
  - ca
  - beacon-trust
  - tls-fingerprint
  - drone-coordinator
  - drone-beacon
  - drone-swarm-common
  - beta
created: 2026-12-21T18:27:19.907Z
updated: 2026-12-21T19:10:51.194Z
---

# Plan: Remove `beacon_trust.tls_fingerprint`, Enforce CA-Only Identity, Add Symmetric Filesystem Trust

## 1. Summary

This plan removes the `tls_fingerprint` column from the coordinator's `beacon_trust` table. After this change, the coordinator identifies an inbound node by one method only: the node's client certificate must chain to the swarm certificate authority (CA), and the certificate's leaf public key must match the registered public key.

This plan also adds "symmetric filesystem trust". A node and the coordinator that run on the same host use the shared filesystem as an out-of-band channel. The node reads the coordinator certificate from the disk. The coordinator finds the node's public key on the disk. This lets a same-host node become approved and receive a certificate with no pre-approval token.

This plan is Workstream 8, item 1. It is the first of two plans. The second plan, `plan-ws8-session-keys`, is strictly downstream of this plan.

## 2. Why

ADR 317 made the CA the node identity proof. The fingerprint column is a leftover from the earlier "trust on first use" design. It does two jobs:

1. It maps a client certificate to a node id.
2. It is the mutual-TLS pin.

Job 1 is now redundant: the CA chain plus the registered public key does the same work. Job 2 is also redundant, for the same reason.

The fingerprint column is also unreliable. A re-registration that omits the field sets the column to null (`drone-coordinator/src/db/beacon-trust.ts`).

The current same-host auto-approve uses loopback detection only. It fails when the coordinator binds to a non-loopback address (for example, a Tailscale address). This plan replaces that rule with a stronger rule.

## 3. Background — current behavior

- `drone-coordinator/src/mtls.ts` resolves a node id from a client certificate. `resolveCertNodeId` tries the leaf public key first (`getBeaconTrustByPublicKey`), then falls back to the fingerprint (`resolveBeaconIdByFingerprint`).
- `evaluateClientCertProof` returns one of four kinds: `none-presented`, `ca-issued`, `legacy-fingerprint`, `mismatch`. Its only consumer is the registration route (`POST /api/beacons`).
- `drone-coordinator/src/db/beacon-trust.ts` reads and writes `tls_fingerprint`.
- `drone-coordinator/src/ip.ts` has `isLoopbackIp(ip)`. The registration route uses it to set `socketIsLocal`, which drives auto-approve.
- `drone-beacon/src/coordinator-trust.ts` reads `<coordinatorCertDir>/coordinator-cert.pem` from the disk. It does this only when `isLoopbackHost(host)` is true. `isLoopbackHost` is a literal string compare: `localhost`, `127.0.0.1`, or `::1`.
- An unenrolled beacon presents its legacy self-signed RSA certificate (`beacon-cert.pem`). The beacon seeds its client-certificate holder with this certificate at startup (`drone-beacon/src/index.ts`, near line 460).

## 4. Decisions (locked)

- **D1.** Delete the `tls_fingerprint` column. Do **not** delete `fingerprint_confirmed_at`.
- **D2.** A client certificate that does not chain to the CA proves nothing. The coordinator treats it as "no certificate presented".
- **D3.** A node that does not enroll uses a pre-approval token. This is unchanged.
- **D4.** Add one shared helper `isLocalAddress(address)` in `drone-swarm-common`. It is true for loopback or for an address on a local network interface.
- **D5.** The beacon reads the coordinator certificate from the disk when the coordinator host is a local address.
- **D6.** The coordinator auto-approves a registration only when BOTH conditions are true: (a) the socket peer address is a local address, AND (b) the registration public key is found in a configured local node data directory.
- **D7.** This rule replaces loopback-only auto-approve, for beacons AND for extensions.
- **D8.** Keep `fingerprint_confirmed_at` and the `confirm-fingerprint` route. The auto-approve path also sets the field. The announce stays the fallback for manual approval.
- **D9.** Keep the `/health` `tlsFingerprint` field. It is the coordinator's own certificate fingerprint. It is not related to `beacon_trust`.
- **D10.** No hostname resolution. `isLocalAddress` accepts an IP literal only. Document this limit.

## 5. Steps

### Step 1 — Add the shared helper `isLocalAddress`

Create `drone-swarm-common/src/local-address.ts`:

```ts
import os from 'node:os';

function normalize(address: string): string {
  let value = address;
  if (value.startsWith('::ffff:')) value = value.slice(7);
  return value.replace(/^\[|\]$/g, '');
}

function isLoopback(normalized: string): boolean {
  if (normalized === '::1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true;
  return false;
}

/**
 * True when `address` is loopback or an address on a local network
 * interface. Accepts an IP literal only; a hostname returns false.
 */
export function isLocalAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = normalize(address);
  if (isLoopback(normalized)) return true;
  for (const infos of Object.values(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (normalize(info.address) === normalized) return true;
    }
  }
  return false;
}
```

Add `export * from './local-address.js';` to `drone-swarm-common/src/index.ts`.

Write `drone-swarm-common/test/local-address.test.ts`. Test loopback (`127.0.0.1`, `::1`, `::ffff:127.0.0.1`), a mocked local interface address, a remote address, a hostname, and `undefined`.

### Step 2 — Add the coordinator config key `localNodeDirs`

In `drone-swarm-common/src/config-file.ts`:

- Add `localNodeDirs?: string[];` to `ServerConfigFile`.
- Add `'localNodeDirs'` to `ALLOWED_KEYS`.
- In `validateConfigFile`, add:

```ts
if (value.localNodeDirs !== undefined) {
  if (
    !Array.isArray(value.localNodeDirs) ||
    !value.localNodeDirs.every(
      p => typeof p === 'string' && p.trim().length > 0
    )
  ) {
    errors.push('"localNodeDirs" must be an array of non-empty strings');
  }
}
```

Default value: `['~/.drone-beacon']`. Define it as `export const DEFAULT_LOCAL_NODE_DIRS = ['~/.drone-beacon'];` in the same file.

### Step 3 — Add the coordinator module `local-node.ts`

Create `drone-coordinator/src/local-node.ts`. Follow the pattern of `drone-coordinator/src/auto-approve.ts` (a module-level value with a setter and a getter).

```ts
import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_LOCAL_NODE_DIRS } from 'drone-swarm-common';

let localNodeDirs: string[] = [...DEFAULT_LOCAL_NODE_DIRS];

export function setLocalNodeDirs(dirs: string[]): void {
  localNodeDirs = dirs;
}

export function getLocalNodeDirs(): string[] {
  return localNodeDirs;
}

function expand(dir: string): string {
  return dir.startsWith('~/') ? path.join(os.homedir(), dir.slice(2)) : dir;
}

const IDENTITY_FILENAMES = ['beacon-identity.json', 'node-identity.json'];

/**
 * True when `publicKey` is stored in an identity file inside one of the
 * configured local node data directories.
 */
export async function localNodeKeyMatches(publicKey: string): Promise<boolean> {
  if (!publicKey) return false;
  for (const dir of localNodeDirs) {
    const base = expand(dir);
    for (const filename of IDENTITY_FILENAMES) {
      try {
        const raw = await fsp.readFile(path.join(base, filename), 'utf-8');
        const data = JSON.parse(raw);
        if (data.publicKey === publicKey) return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}
```

Write `drone-coordinator/test/local-node.test.ts`. Use a temporary directory. Test a match, a miss, an absent file, and `undefined` public key.

### Step 4 — Wire the config key into the coordinator

In `drone-coordinator/src/index.ts`:

- Add `localNodeDirs: string[];` to the `Config` interface.
- In `parseArgs`, set `localNodeDirs: [...DEFAULT_LOCAL_NODE_DIRS]` in the initial config object.
- After the file merge, add:

```ts
if (merged.localNodeDirs !== undefined) {
  config.localNodeDirs = merged.localNodeDirs as string[];
}
```

- In the serve path, call `setLocalNodeDirs(config.localNodeDirs)` next to `setAutoApproveBeacons(...)`.

### Step 5 — Remove the fingerprint fallback in `mtls.ts`

In `drone-coordinator/src/mtls.ts`:

- Delete `resolveBeaconIdByFingerprint`.
- In `resolveCertNodeId`, keep only the public-key path:

```ts
export function resolveCertNodeId(req: FastifyRequest): string | undefined {
  const publicKey = getClientCertPublicKeyBase64(req);
  if (!publicKey) return undefined;
  const byKey = getBeaconTrustByPublicKey(publicKey);
  return byKey?.beaconId;
}
```

- Replace the `ClientCertProof` union and `evaluateClientCertProof`:

```ts
export type ClientCertProof =
  { kind: 'none-presented' } | { kind: 'ca-issued'; publicKey: string };

export function evaluateClientCertProof(req: FastifyRequest): ClientCertProof {
  const publicKey = getClientCertPublicKeyBase64(req);
  if (publicKey && isClientCertAuthorized(req)) {
    return { kind: 'ca-issued', publicKey };
  }
  return { kind: 'none-presented' };
}
```

- Keep `getClientCertFingerprint`. The reverse-channel WebSocket still uses it to label the admission origin.
- Keep `getClientCertPublicKeyBase64` and `isClientCertAuthorized`.

### Step 6 — Remove the fingerprint column from the database

In `drone-coordinator/src/db/init.ts`:

- Remove `tls_fingerprint TEXT,` from the `beacon_trust` `CREATE TABLE`.
- Remove `tls_fingerprint TEXT,` from the `beacon_trust_new` rebuild DDL.
- Add an idempotent migration next to the existing `approval_token` drop:

```ts
if (beaconTrustCols.some(c => c.name === 'tls_fingerprint')) {
  db.exec('ALTER TABLE beacon_trust DROP COLUMN tls_fingerprint');
}
```

Note: read `beaconTrustCols` **before** the `approval_token` drop. Both migrations must use the same column snapshot.

In `drone-coordinator/src/db/beacon-trust.ts`:

- Remove `tls_fingerprint: string | null;` from `BeaconTrustRow`.
- Remove `tlsFingerprint: row.tls_fingerprint,` from `rowToBeaconTrust`.
- Remove `tls_fingerprint` from the re-registration `UPDATE` and its parameter object.
- Remove `tls_fingerprint` from the `INSERT` column list and its parameter object.
- Rename the option `{ socketIsLocal?: boolean }` to `{ autoApprove?: boolean }`. Use it in both the status and the `fingerprintConfirmedAt` expressions:

```ts
const status: BeaconTrustStatus =
  autoApprove || isAutoApproveBeacons() ? 'approved' : 'pending';
const approvedAt = autoApprove || isAutoApproveBeacons() ? now : null;
const fingerprintConfirmedAt =
  req.fingerprintConfirmed === true || autoApprove ? now : null;
```

### Step 7 — Update the registration route

In `drone-coordinator/src/routes/beacons.ts`:

- Import `isLocalAddress` from `drone-swarm-common` and `localNodeKeyMatches` from `../local-node.js`. Delete the `isLoopbackIp` import.
- Replace the proof block with:

```ts
const proof = evaluateClientCertProof(request);
if (proof.kind === 'ca-issued' && proof.publicKey !== request.body.publicKey) {
  return reply.code(403).send({
    error: 'Client certificate does not prove the claimed TLS identity',
  });
}
```

- Build the trust request without `tlsFingerprint`:

```ts
const trustReq: RegisterBeaconTrustRequest = {
  id: request.body.id,
  name: request.body.name,
  host: request.body.host,
  port: request.body.port,
  publicKey: request.body.publicKey,
  fingerprintConfirmed: request.body.fingerprintConfirmed,
  extension: request.body.extension,
};
```

- Compute the auto-approve flag, then register:

```ts
const autoApprove =
  isLocalAddress(request.ip) &&
  (await localNodeKeyMatches(request.body.publicKey));
const trust = db.registerBeaconTrust(trustReq, { autoApprove });
```

Apply the same change at the second `registerBeaconTrust` call site in this file.

### Step 8 — Delete `ip.ts`

`drone-coordinator/src/ip.ts` is now unused. Delete the file and its test. Confirm with a workspace search for `isLoopbackIp` and `from '../ip.js'` that nothing imports it.

### Step 9 — Update the shared registration bodies

Remove the `tlsFingerprint` field from every registration body:

- `drone-swarm-common/src/extension-server.ts` (the `register` body).
- `drone-swarm-common/src/pre-approval-redeem.ts` (the registration body).
- `drone-beacon/src/coordinator-client.ts` (the `registerBeacon` body and its `tlsFingerprint` parameter).

Change the `registerBeacon` signature from `(identity, tlsFingerprint)` to `(identity)`. Update the caller in `drone-beacon/src/index.ts`.

### Step 10 — Widen the beacon disk-read gate

In `drone-beacon/src/coordinator-trust.ts`:

- Import `isLocalAddress` from `drone-swarm-common`.
- Delete `isLoopbackHost`.
- Replace the gate `opts.coordinatorHost && isLoopbackHost(opts.coordinatorHost)` with `opts.coordinatorHost && isLocalAddress(opts.coordinatorHost)`.
- Update the function comment to say "local address" and to state the hostname limit.

### Step 11 — Update the coordinator types

In `drone-coordinator/src/types.ts`, remove `tlsFingerprint` from `BeaconTrust`, `RegisterBeaconRequest`, and `RegisterBeaconTrustRequest`.

### Step 12 — Update the coordinator UI

- `drone-coordinator-ui/src/lib/types.ts`: remove `tlsFingerprint?: string | null;`.
- `drone-coordinator-ui/src/pages/beacon-detail.tsx`: remove the "TLS Fingerprint" display block (near lines 284-290).

### Step 13 — Rewrite the tests

Rewrite these tests for the new contract. Do `mtls.test.ts` first; it asserts `evaluateClientCertProof` directly.

- `drone-coordinator/test/mtls.test.ts` — the two-kind proof union; the public-key-only resolver.
- `drone-coordinator/test/registration-ca.test.ts` — a non-chaining cert is treated as no certificate; a CA cert wrapping a different key is a 403.
- `drone-coordinator/test/db.test.ts` — the `tls_fingerprint` drop migration.
- `drone-coordinator/test/routes/beacons.test.ts` — the body without `tlsFingerprint`.
- `drone-coordinator/test/beacon-ws.test.ts`, `beacon-ws-web-port.test.ts`, `beacon-view.test.ts` — remove fingerprint references.
- `drone-beacon/test/coordinator-trust.test.ts` — the local-address gate.
- `drone-beacon/test/coordinator-client.test.ts` — the body without `tlsFingerprint`.
- `drone-swarm-common/test/extension-server.test.ts`, `pre-approval-redeem.test.ts` — the body without `tlsFingerprint`.

Add new tests:

- Auto-approve requires BOTH signals. A local address with no key file stays `pending`. A key file with a remote address stays `pending`. Both together gives `approved`.
- Auto-approve sets `fingerprintConfirmedAt`.
- The beacon disk read fires for a local non-loopback address, and does not fire for a remote address or a hostname.

### Step 14 — Update the documentation

- `docs/agents/swarm-plugin.md`: describe the two-signal auto-approve rule, the `localNodeDirs` key, and the hostname limit.
- `docs/agents/swarm-extensions.md`: state that a same-host extension also uses the two-signal rule.
- Write a new ADR `docs/adr/332-ca-only-identity-and-symmetric-filesystem-trust.md`. Add its row to `docs/adr/index.md`. The ADR must state D1 to D10 and record that it departs from ADR 316 D6.

### Step 15 — Check the work against the validation criteria

Run every item in section 6. Do not report the plan complete until every item passes.

## 6. Validation criteria

1. LSP reports no errors in any package.
2. `pnpm run lint` passes with no errors.
3. `pnpm -r run build` passes with no errors.
4. `pnpm run test` passes.
5. `tsc -p tsconfig.test.json` passes.
6. A workspace search for `tls_fingerprint` returns no source hits outside `docs/` and `.drone-agent/`.
7. A workspace search for `resolveBeaconIdByFingerprint` and `isLoopbackIp` returns no hits.
8. The `beacon_trust` table, after `initDatabase`, has no `tls_fingerprint` column. Prove this with a test.
9. A same-host node (local address AND a matching identity file) auto-approves. A node with only one signal stays `pending`. Prove both with tests.
10. A registration body without `tlsFingerprint` succeeds. A `ca-issued` certificate that wraps a different public key returns 403.

## 7. Execution summary (2026-12-21)

Executed end to end on branch `rc/beta-1`. All 15 steps done, all 10 validation criteria pass.

**Landed:**
- `drone-swarm-common/src/local-address.ts` (new) — `isLocalAddress` (loops back or a local interface address; normalises `::ffff:` and `[]`). Exported from `index.ts`.
- `drone-swarm-common/src/config-file.ts` — `localNodeDirs` key + `DEFAULT_LOCAL_NODE_DIRS = ['~/.drone-beacon']` + validation.
- `drone-coordinator/src/local-node.ts` (new) — `setLocalNodeDirs`/`getLocalNodeDirs`/`localNodeKeyMatches`.
- `drone-coordinator/src/index.ts` — `localNodeDirs` config field, file merge, `setLocalNodeDirs` at serve.
- `drone-coordinator/src/mtls.ts` — deleted `resolveBeaconIdByFingerprint`; public-key-only `resolveCertNodeId`; two-kind `ClientCertProof` union + `evaluateClientCertProof(req)` (dropped the second arg).
- `drone-coordinator/src/db/init.ts` — column removed from the DDL and the port-rebuild DDL; idempotent `DROP COLUMN tls_fingerprint` migration added BEFORE the `approval_token` drop (same column snapshot).
- `drone-coordinator/src/db/beacon-trust.ts` — column removed from row/select/insert/update; option renamed `socketIsLocal` -> `autoApprove`.
- `drone-coordinator/src/routes/beacons.ts` — both call sites compute `autoApprove = isLocalAddress(request.ip) && await localNodeKeyMatches(publicKey)`; 403 only when `ca-issued` key != claimed key.
- `drone-coordinator/src/ip.ts` deleted (no test file existed).
- `drone-beacon/src/coordinator-trust.ts` — deleted `isLoopbackHost`; gate is now `isLocalAddress(opts.coordinatorHost)`.
- `drone-beacon/src/coordinator-client.ts` + `drone-beacon/src/index.ts` — `registerBeacon(identity)` (dropped the fingerprint arg) at both call sites.
- `drone-swarm-common/src/extension-server.ts`, `pre-approval-redeem.ts` — `tlsFingerprint` dropped from registration bodies.
- `drone-coordinator/src/types.ts`, `drone-coordinator-ui/src/lib/types.ts`, `beacon-detail.tsx` — `tlsFingerprint` removed.
- `docs/agents/swarm-plugin.md` (two-signal rule + `localNodeDirs` + hostname limit), `docs/agents/swarm-extensions.md` (same-host extension uses the rule).
- `docs/adr/332-ca-only-identity-and-symmetric-filesystem-trust.md` (new, D1-D10, departs from ADR 316 D6) + row in `docs/adr/index.md`.

**Tests:** `isLocalAddress` unit test (new); `local-node` test (new); `config-file` `localNodeDirs` validation; `mtls.test.ts` rewritten to the two-kind union / public-key-only resolver; `registration-ca.test.ts` (non-CA cert -> 201 pending, CA cert wrapping a different key -> 403); `db.test.ts` (drop-migration test, renamed auto-approve tests, fixed port-rebuild fixture); `routes/beacons.test.ts` (two-signal auto-approve cases incl. local+key, remote+key, local extension, remote extension); `beacon-ws-web-port`, `ca-issue`, `rate-limit`, `routes/extensions` (`socketIsLocal` -> `autoApprove`); `drone-beacon/test/coordinator-trust.test.ts` (local non-loopback read, hostname no-read); `drone-beacon/test/coordinator-client.test.ts` (`registerBeacon(identity)`).

**Validation (all pass):** LSP clean; `pnpm run lint` 0 errors; `pnpm -r run build` 0 errors; `pnpm run test` 5388 passed / 421 files; `tsc -p tsconfig.test.json` 0 errors; no `tls_fingerprint` source hits outside the mandated drop-migration + its test; no `resolveBeaconIdByFingerprint`/`isLoopbackIp` hits; drop-migration test proves the column is gone; two-signal auto-approve proven both ways; body without `tlsFingerprint` succeeds and a CA cert wrapping a different key returns 403.

**Trap hit:** the LSP served a long-lived stale snapshot (old line numbers for `beacons.ts`/`beacon-trust.ts`, and `socketIsLocal` in already-rewritten test files) while `pnpm -r run build` and `npx tsc -p tsconfig.test.json` both returned 0 errors. A clean `rm -rf drone-coordinator/dist ... && pnpm -r run build` (per AGENTS.md "Stale LSP Results") cleared it. Trust the compiler over the language server.

**Note:** the UI package (`drone-coordinator-ui`) has a pre-existing flaky failure (`React.act is not a function`), unaffected by this change — it moved between `wiki.test.tsx`/`App.test.tsx` across identical runs and passes on re-run.
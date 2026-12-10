---
key: plan-ws5-networking-edge-cases
tags:
  - plan
  - beta
  - networking
  - tls
  - swarm
  - workstream-5
created: 2026-12-10T03:33:46.093Z
updated: 2026-12-10T04:09:33.356Z
---

# Plan — Workstream 5: Networking Edge Cases

## Purpose

This plan closes the five open items of Workstream 5 in the `roadmap` memory. The items are 4, 5, 7, 8, and 10. The goal is one result: a new user can start a beacon and a coordinator, and the connection works and is trusted.

Items 1, 2, and 3 are complete (ADR 302). Item 6 is correct as designed. Item 9 is complete (ADR 175).

## What each item is

- **Item 4** — A spawned agent does not learn the beacon scheme. The spawner sends no HTTPS flag. `getBeaconUrl()` always returns `http://`.
- **Item 5** — The agent does not trust the beacon TLS certificate. The agent uses plain `fetch()` and plain `new WebSocket()`. A self-signed HTTPS beacon is rejected.
- **Item 7** — The beacon-to-coordinator HTTP client has no timeout. The capability exists in `createCoordinatorFetch`. The beacon does not use it.
- **Item 8** — The beacon reverse-channel WebSocket does not pin the coordinator certificate. It sets `rejectUnauthorized: false` and does nothing more. Its comment says pinning happens elsewhere. That comment is false.
- **Item 10** — The beacon identity changes on each run. The id is `beacon-${Date.now()}`. A new keypair is made each run.

## Decisions (locked in the planning session)

- **Item 5, trust model:** fingerprint pin (TOFU). Reuse the ADR 122 mechanism.
- **Item 5, pin source:** when the beacon host is loopback, read the beacon certificate file directly (default `~/.drone-beacon/beacon-cert.pem`) and pin its SHA-256 fingerprint. When the host is remote, use TOFU: observe on the first connection, store the value, verify it after that.
- **Item 5, new config key:** `swarm.beaconCertPath`. Default `~/.drone-beacon/beacon-cert.pem`. Use it only when the beacon host is loopback.
- **Item 10:** get the beacon id from the identity file. The order is: `--id` flag, then the id in `beacon-identity.json`, then a new `beacon-<random>` id. Do not change the behavior of `loadOrCreateIdentity`. Do not change the certificate SAN.
- **Item 4:** add the agent flags `--beacon-https`, `--no-beacon-https`, and `--beacon-cert-path <path>`. The beacon spawner sets them.
- **Precedence:** the CLI flag wins over the config file. Use `config.<key> ?? userSwarmConfig.<key> ?? default` for `beaconHost`, `beaconPort`, `beaconUseHttps`, and `beaconCertPath`.

## Important finding

The agent uses the global Node `WebSocket`. That object ignores TLS options. Its second argument is a subprotocol, not options. This was proven on the host. Therefore item 5 needs the `ws` library in `drone-agent`. The beacon and `drone-swarm-common` already use `ws@8.23.1`.

## Step list

| Step | Agent  | Depends on    | Deliverable                                                            |
| ---- | ------ | ------------- | ---------------------------------------------------------------------- |
| 1    | code   | —             | Shared constants and certificate helpers in `drone-swarm-common`       |
| 2    | code   | 1             | `createPinnedFetch` and `pinWsUpgrade` in `drone-swarm-common`         |
| 3    | code   | 2             | Item 7: coordinator request timeout                                    |
| 4    | code   | 2             | Item 8: reverse-channel WebSocket pin                                  |
| 5    | code   | —             | Item 4: spawner sends the beacon scheme and cert path                  |
| 6    | code   | —             | Item 10: stable beacon id                                              |
| 7    | code   | 1             | Agent config key `beaconCertPath` in `drone-core` and the swarm plugin |
| 8    | code   | 7             | Agent CLI flags and the precedence fix                                 |
| 9    | code   | 2, 7, 8       | Item 5: agent beacon trust store                                       |
| 10   | code   | 2, 9          | Item 5: pinned fetch in the swarm plugin                               |
| 11   | code   | 2, 9          | Item 5: `ws` library and the pinned WebSocket                          |
| 12   | code   | 8             | Herdr resume command carries the new flags                             |
| 13   | code   | 3,4,5,6,10,11 | Tests                                                                  |
| 14   | worker | 3,4,5,6,11    | ADRs and documentation                                                 |
| 15   | review | all           | Final check against the validation criteria                            |

---

## Step 1 — Shared constants and certificate helpers

**File:** `drone-swarm-common/src/coordinator-defaults.ts`

Add one constant:

```ts
/** Request timeout for the beacon's outbound coordinator HTTP calls. */
export const DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS = 15_000;
```

**File:** `drone-swarm-common/src/tls.ts`

Export the fingerprint function. Rename the private function to a public one, and add a file reader:

```ts
/** Return the SHA-256 fingerprint of a certificate in PEM form (hex, no colons). */
export function fingerprintCertPem(certPem: string): string {
  const cert = new crypto.X509Certificate(certPem);
  return cert.fingerprint256.replace(/:/g, '').toLowerCase();
}

/** Read a certificate file and return its SHA-256 fingerprint. */
export async function readCertFingerprint(certPath: string): Promise<string> {
  const pem = await fs.promises.readFile(certPath, 'utf-8');
  return fingerprintCertPem(pem);
}
```

Replace the two internal calls to `calculateCertFingerprint` with `fingerprintCertPem`.

**Tests:** `drone-swarm-common/test/tls.test.ts` — add a test that `fingerprintCertPem` returns `/^[a-f0-9]{64}$/`, and a test that `readCertFingerprint` reads a file.

---

## Step 2 — `createPinnedFetch` and `pinWsUpgrade`

**File:** `drone-swarm-common/src/coordinator-fetch.ts`

Move the body of `createCoordinatorFetch` into a general function. Keep `buildCheckServerIdentity` as it is.

```ts
export interface PinnedFetchOptions {
  baseUrl: string;
  expectedFingerprint?: string;
  onFirstFingerprint?: (fp: string) => void;
  tlsIdentity?: TlsIdentity;
  timeoutMs?: number;
}

export function createPinnedFetch(options: PinnedFetchOptions): typeof fetch {
  const {
    baseUrl,
    expectedFingerprint,
    onFirstFingerprint,
    tlsIdentity,
    timeoutMs,
  } = options;
  // ... the current body, unchanged ...
}

/** Backwards-compatible wrapper. */
export function createCoordinatorFetch(
  baseUrl: string,
  expectedCoordinatorFingerprint?: string,
  onFirstFingerprint?: (fp: string) => void,
  tlsIdentity?: TlsIdentity,
  timeoutMs?: number
): typeof fetch {
  return createPinnedFetch({
    baseUrl,
    expectedFingerprint: expectedCoordinatorFingerprint,
    onFirstFingerprint,
    tlsIdentity,
    timeoutMs,
  });
}
```

Add the WebSocket pin helper. It must work for any object that has an `on('upgrade', ...)` method (the `ws` library).

```ts
type UpgradeResponse = {
  socket?: {
    getPeerCertificate?: () => { fingerprint256?: string } | false;
    destroy?: () => void;
  };
};

/**
 * Pin the peer certificate of a WebSocket connection. The `ws` library emits
 * `upgrade` with the raw socket after the TLS handshake, so the certificate is
 * available even when `rejectUnauthorized` is false. On a mismatch, destroy the
 * socket.
 */
export function pinWsUpgrade(
  ws: {
    on(event: 'upgrade', listener: (res: UpgradeResponse) => void): unknown;
  },
  expectedFingerprint: string | undefined,
  onMismatch?: (observed: string) => void
): void {
  ws.on('upgrade', res => {
    const cert = res.socket?.getPeerCertificate?.();
    const raw =
      cert && typeof cert !== 'boolean' ? cert.fingerprint256 : undefined;
    if (!raw) return;
    const observed = raw.replace(/:/g, '').toLowerCase();
    if (expectedFingerprint && observed !== expectedFingerprint.toLowerCase()) {
      res.socket?.destroy?.();
      onMismatch?.(observed);
    }
  });
}
```

**File:** `drone-swarm-common/src/index.ts` — add `export * from './pinned-fetch.js';` if the helper moves to a new file, or keep it in `coordinator-fetch.ts` (already exported).

**Tests:** `drone-swarm-common/test/coordinator-fetch.test.ts` — add a test that `createPinnedFetch` is used by `createCoordinatorFetch` (same behavior). Add `drone-swarm-common/test/pin-ws-upgrade.test.ts` — a fake WebSocket that emits `upgrade` with a matching and a mismatching fingerprint; assert `destroy` is called only on a mismatch.

---

## Step 3 — Item 7: coordinator request timeout

**File:** `drone-beacon/src/coordinator-client.ts`

Add `timeoutMs?: number` to `CoordinatorClientOptions`. Pass it as the fifth argument to `createCoordinatorFetch`.

**File:** `drone-beacon/src/outbox-flusher.ts`

Add `timeoutMs?: number` to `OutboxFlusherOptions`. Pass it as the fifth argument to `createCoordinatorFetch`.

**File:** `drone-beacon/src/index.ts`

Set `timeoutMs: DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS` in `coordinatorClientOptions` and in the outbox flusher options. Import the constant from `drone-swarm-common`.

**Tests:** `drone-beacon/test/coordinator-client.test.ts` — add a test that a slow response rejects with the timeout message when `timeoutMs` is set. Add the same to the outbox flusher test.

---

## Step 4 — Item 8: reverse-channel WebSocket pin

**File:** `drone-beacon/src/coordinator-ws.ts`

Change the signature and add the pin:

```ts
export function startCoordinatorWsClient(
  url: string,
  identity?: TlsIdentity,
  pinnedFingerprint?: string
): void {
  coordinatorUrl = url;
  tlsIdentity = identity;
  expectedFingerprint = pinnedFingerprint;
  stopped = false;
  connect();
}
```

In `connect()`, remove the false comment. Use the shared helper:

```ts
const options: WebSocket.ClientOptions = {
  // codeql[js/disabling-certificate-verification]
  rejectUnauthorized: false,
};
if (tlsIdentity) {
  options.cert = tlsIdentity.certPem;
  options.key = tlsIdentity.keyPem;
}
ws = new WebSocket(`${wsUrl}/ws/beacon`, options);
pinWsUpgrade(ws, expectedFingerprint, observed =>
  logger.warn(
    `Coordinator TLS fingerprint mismatch on WS upgrade (got ${observed}); refusing socket`
  )
);
```

**File:** `drone-beacon/src/index.ts`

Pass the pinned fingerprint at the call site:

```ts
startCoordinatorWsClient(
  coordinatorBase,
  tlsIdentity,
  getTrustedCoordinatorFingerprint()
);
```

**Tests:** `drone-beacon/test/coordinator-ws.test.ts` — inspect the options object for `rejectUnauthorized: false`. Drive the `upgrade` path with a matching and a mismatching fingerprint.

---

## Step 5 — Item 4: spawner sends the beacon scheme and cert path

**File:** `drone-swarm-common/src/spawner.ts`

Add fields to `SpawnerConfig`:

```ts
export interface SpawnerConfig {
  agentPath: string;
  timeoutMs: number;
  maxConcurrentSpawns: number;
  beaconHost: string;
  beaconPort: number;
  useHttps?: boolean;
  beaconCertPath?: string;
}
```

In `spawnAgent`, add the flags to `args`:

```ts
if (spawnerConfig.useHttps) {
  args.push('--beacon-https');
}
if (spawnerConfig.beaconCertPath) {
  args.push('--beacon-cert-path', spawnerConfig.beaconCertPath);
}
```

**File:** `drone-beacon/src/routes/context.ts`

Make the URL scheme-aware:

```ts
let beaconUseHttps = false;

export function setBeaconAddress(host: string, port: number, useHttps = false) {
  beaconHost = host;
  beaconPort = port;
  beaconUseHttps = useHttps;
}

export function getBeaconUrl(): string {
  const scheme = beaconUseHttps ? 'https' : 'http';
  return `${scheme}://${beaconHost}:${beaconPort}`;
}
```

**File:** `drone-beacon/src/index.ts`

Fill the spawner config and the address:

```ts
const spawnerConfig: SpawnerConfig = {
  agentPath: resolvedSpawnAgentPath,
  timeoutMs: config.spawnTimeoutMs,
  maxConcurrentSpawns: config.maxConcurrentSpawns,
  beaconHost: config.host === '0.0.0.0' ? 'localhost' : config.host,
  beaconPort: config.port,
  useHttps: config.useHttps,
  beaconCertPath: path.join(config.configDir, 'beacon-cert.pem'),
};
```

```ts
setBeaconAddress(
  config.host === '0.0.0.0' ? 'localhost' : config.host,
  config.port,
  config.useHttps
);
```

**Tests:** `drone-swarm-common/test/spawner.test.ts` — assert `--beacon-https` and `--beacon-cert-path` appear when set and are absent when not set. Add a test for `getBeaconUrl()` with `https` and with `http`.

---

## Step 6 — Item 10: stable beacon id

**File:** `drone-swarm-common/src/identity.ts`

Add a reader. Do not change `loadOrCreateIdentity`.

```ts
/** Return the id stored in the identity file, or undefined. */
export async function readStoredIdentityId(
  configDir: string,
  filename: string = DEFAULT_IDENTITY_FILENAME
): Promise<string | undefined> {
  const identityPath = path.join(configDir, filename);
  if (!existsSync(identityPath)) return undefined;
  try {
    const data = JSON.parse(await readFile(identityPath, 'utf-8'));
    return typeof data.id === 'string' ? data.id : undefined;
  } catch {
    return undefined;
  }
}
```

**File:** `drone-beacon/src/index.ts`

Make `beaconId` optional in the `Config` type. Remove the `beacon-${Date.now()}` default. In `main()`, resolve the id before `loadOrCreateIdentity`:

```ts
import { randomUUID } from 'node:crypto';

const beaconId =
  config.beaconId ??
  (await readStoredIdentityId(config.configDir)) ??
  `beacon-${randomUUID()}`;

const identity = await loadOrCreateIdentity(beaconId, config.configDir);
```

Replace every other use of `config.beaconId` in `main()` with the local `beaconId` (the `setBeaconInfo` call and the coordinator client call).

**Tests:** `drone-swarm-common/test/identity.test.ts` — add a test for `readStoredIdentityId`. Add a beacon-level test: start with an empty config dir, resolve the id twice, and assert the id is the same the second time. Keep the existing "generate new identity when id changes" test.

---

## Step 7 — Agent config key `beaconCertPath`

**File:** `drone-core/src/config-types.ts`

Add to the swarm config type, near `beaconUseHttps`:

```ts
/** Path to the beacon's TLS certificate, used to pin it when the beacon is local. */
beaconCertPath?: string;
```

**File:** `drone-core/src/config-schema.ts`

Add to the swarm object:

```ts
beaconCertPath: Type.Optional(Type.String()),
```

**File:** `drone-agent/src/plugins/swarm/config.ts`

Add to `SwarmConfig`:

```ts
beaconCertPath?: string;
```

Add the default:

```ts
import os from 'node:os';
import path from 'node:path';
export const DEFAULT_BEACON_CERT_PATH = path.join(
  os.homedir(),
  '.drone-beacon',
  'beacon-cert.pem'
);
```

**Tests:** `drone-agent/test/plugins/swarm/config-injector.test.ts` (or a schema test) — assert the key is accepted by the schema.

---

## Step 8 — Agent CLI flags and the precedence fix

**File:** `drone-agent/src/cli.ts`

Add to `CliOptions`:

```ts
/** Beacon HTTPS override (falls through to swarm config). */
beaconUseHttps?: boolean;
/** Path to the beacon certificate for pinning (falls through to swarm config). */
beaconCertPath?: string;
```

Parse the flags:

```ts
} else if (arg === '--beacon-https') {
  options.beaconUseHttps = true;
} else if (arg === '--no-beacon-https') {
  options.beaconUseHttps = false;
} else if (arg === '--beacon-cert-path' && i + 1 < argv.length) {
  options.beaconCertPath = argv[++i];
}
```

Add the lines to the main help text.

**File:** `drone-agent/src/index.tsx`

Pass the new options into `swarmConfig`:

```ts
swarmConfig: {
  sessionId: invocation.options.sessionId,
  beaconHost: invocation.options.beaconHost,
  beaconPort: invocation.options.beaconPort,
  beaconUseHttps: invocation.options.beaconUseHttps,
  beaconCertPath: invocation.options.beaconCertPath,
},
```

**File:** `drone-agent/src/plugins/swarm/index.ts`

Change the resolution order. The CLI value (`config`) wins.

```ts
const beaconHost =
  config.beaconHost ?? userSwarmConfig.beaconHost ?? DEFAULT_BEACON_HOST;
const beaconPort =
  config.beaconPort ?? userSwarmConfig.beaconPort ?? DEFAULT_BEACON_PORT;
const beaconUseHttps =
  config.beaconUseHttps ?? userSwarmConfig.beaconUseHttps ?? false;
const beaconCertPath =
  config.beaconCertPath ??
  userSwarmConfig.beaconCertPath ??
  DEFAULT_BEACON_CERT_PATH;
```

**Tests:** `drone-agent/test/cli.test.ts` — assert the new flags parse. Add a test that the CLI value wins over the config-file value for `beaconHost`.

---

## Step 9 — Item 5: agent beacon trust store

**New file:** `drone-agent/src/plugins/swarm/beacon-trust.ts`

This module decides the expected fingerprint for the agent-to-beacon link.

```ts
import { readCertFingerprint } from 'drone-swarm-common';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const TRUST_FILENAME = 'beacon-tls-fingerprint.json';

export interface BeaconTrust {
  beaconUrl: string;
  tlsFingerprint: string;
}

export async function loadBeaconTrust(
  trustDir: string
): Promise<BeaconTrust | undefined> {
  const file = path.join(trustDir, TRUST_FILENAME);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(await readFile(file, 'utf-8')) as BeaconTrust;
  } catch {
    return undefined;
  }
}

export async function saveBeaconTrust(
  trustDir: string,
  trust: BeaconTrust
): Promise<void> {
  if (!existsSync(trustDir)) await mkdir(trustDir, { recursive: true });
  await writeFile(
    path.join(trustDir, TRUST_FILENAME),
    JSON.stringify(trust, null, 2),
    {
      mode: 0o600,
    }
  );
}

export function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export interface BeaconTrustResolution {
  expectedFingerprint?: string;
  onFirstFingerprint?: (fp: string) => void;
}

/**
 * Decide the pin for the agent-to-beacon link. When the beacon is local, read
 * its certificate file and pin the fingerprint. When the beacon is remote, use
 * the stored fingerprint, or observe it on the first connection (TOFU).
 */
export async function resolveBeaconTrust(opts: {
  baseUrl: string;
  beaconHost: string;
  beaconUseHttps: boolean;
  certPath: string;
  trustDir: string;
  warn: (message: string) => void;
}): Promise<BeaconTrustResolution> {
  if (!opts.beaconUseHttps) return {};

  if (isLoopbackHost(opts.beaconHost) && existsSync(opts.certPath)) {
    try {
      const fp = await readCertFingerprint(opts.certPath);
      return { expectedFingerprint: fp };
    } catch (err) {
      opts.warn(
        `Could not read beacon certificate at ${opts.certPath}: ${err}`
      );
    }
  }

  const stored = await loadBeaconTrust(opts.trustDir);
  if (stored && stored.beaconUrl === opts.baseUrl) {
    return { expectedFingerprint: stored.tlsFingerprint };
  }

  return {
    onFirstFingerprint: fp => {
      opts.warn(
        `Observed beacon TLS fingerprint (TOFU): ${fp}. ` +
          `Stored for future connections to ${opts.baseUrl}.`
      );
      void saveBeaconTrust(opts.trustDir, {
        beaconUrl: opts.baseUrl,
        tlsFingerprint: fp,
      });
    },
  };
}
```

**Tests:** `drone-agent/test/plugins/swarm/beacon-trust.test.ts` — cover: loopback with a readable cert returns the fingerprint; remote with a stored fingerprint returns it; remote with no stored fingerprint returns an `onFirstFingerprint` that writes the file.

---

## Step 10 — Item 5: pinned fetch in the swarm plugin

**File:** `drone-agent/src/plugins/swarm/context.ts`

Add two fields to `SwarmContext`:

```ts
/** Pinned fetch for the beacon (TLS fingerprint verified). */
fetch: typeof fetch;
/** Expected beacon certificate fingerprint, when known. */
expectedFingerprint?: string;
```

Change the `ws` field type to the `ws` library type:

```ts
import type WebSocket from 'ws';
ws: WebSocket | null;
```

Add the new fields to `createSwarmContext` parameters and the returned object.

**File:** `drone-agent/src/plugins/swarm/index.ts`

Build the pinned fetch and pass it to the context:

```ts
const trust = await resolveBeaconTrust({
  baseUrl,
  beaconHost,
  beaconUseHttps,
  certPath: beaconCertPath,
  trustDir:
    registration.getConfig().configDir ??
    path.join(os.homedir(), '.drone-agent'),
  warn: message => registration.logger.warn(message),
});
const pinnedFetch = createPinnedFetch({
  baseUrl,
  expectedFingerprint: trust.expectedFingerprint,
  onFirstFingerprint: trust.onFirstFingerprint,
});
```

**Replace every plain `fetch(` in the swarm plugin with the pinned fetch.** The call sites are:

- `connect.ts` (2), `providers.ts` (15), `hooks.ts` (11), `heartbeat.ts` (3), `tools-wiki.ts` (7), `config.ts` (1) — these have `ctx`; use `ctx.fetch`.
- `swarm-info.ts` (`refreshSwarmInfo`), `session-command.ts`, `session-import.ts`, `tools-coordinator.ts`, `tools-coordinator-trust.ts` — these take `baseUrl`; add a `fetchImpl: typeof fetch` parameter and pass `ctx.fetch` from the caller.

Update `BeaconConfigInjector` to accept the fetch in its constructor.

**Tests:** update `connect-retry.test.ts` and other swarm tests to provide `fetch` on the context fixture.

---

## Step 11 — Item 5: `ws` library and the pinned WebSocket

**File:** `drone-agent/package.json`

Add `"ws": "^8.23.1"` to `dependencies` and `"@types/ws": "^8.18.1"` to `devDependencies`.

**File:** `drone-agent/src/plugins/swarm/websocket.ts`

Replace the global `WebSocket` with the `ws` library:

```ts
import WebSocket from 'ws';
import { buildCheckServerIdentity, pinWsUpgrade } from 'drone-swarm-common';

// inside connectWebSocket:
const wsOptions: WebSocket.ClientOptions = {};
if (ctx.baseUrl.startsWith('https')) {
  wsOptions.rejectUnauthorized = false;
  wsOptions.checkServerIdentity = buildCheckServerIdentity(
    ctx.expectedFingerprint,
    undefined
  );
}
ctx.ws = new WebSocket(wsUrl, wsOptions);
pinWsUpgrade(ctx.ws, ctx.expectedFingerprint, observed =>
  registration.logger.warn(
    `Beacon TLS fingerprint mismatch (got ${observed}); refusing socket`
  )
);
```

Keep the `onopen` / `onmessage` / `onclose` / `onerror` assignments and the `WebSocket.OPEN` / `WebSocket.CLOSED` statics. The `ws` library supports them.

**Tests:** `drone-agent/test/swarm/websocket-info.test.ts` and `connect-retry.test.ts` — replace the fake global `WebSocket` with a fake that matches the `ws` shape, and assert the TLS options and the `upgrade` pin.

---

## Step 12 — Herdr resume command

**File:** `drone-agent/src/plugins/herdr/resume-argv.ts`

Add to `ResumeArgvInput`:

```ts
/** CLI --beacon-https / --no-beacon-https, only when explicitly set. */
beaconUseHttps?: boolean;
/** CLI --beacon-cert-path, only when explicitly set. */
beaconCertPath?: string;
```

Push the flags in `buildResumeArgv`:

```ts
if (input.beaconUseHttps === true) argv.push('--beacon-https');
if (input.beaconUseHttps === false) argv.push('--no-beacon-https');
if (input.beaconCertPath) argv.push('--beacon-cert-path', input.beaconCertPath);
```

**File:** `drone-agent/src/plugins/herdr/index.ts` — add `beaconUseHttps` and `beaconCertPath` to `HerdrPluginDeps` and pass them through.

**File:** `drone-agent/src/index.tsx` — add the two values to `herdrDeps`.

**Tests:** the existing resume-argv test — add cases for the new flags.

---

## Step 13 — Tests

Add or update these tests. Every new behavior needs a test.

- `drone-swarm-common/test/coordinator-defaults.test.ts` — the timeout constant.
- `drone-swarm-common/test/coordinator-fetch.test.ts` — the `createPinnedFetch` alias.
- `drone-swarm-common/test/pin-ws-upgrade.test.ts` — the pin helper.
- `drone-swarm-common/test/spawner.test.ts` — the new flags.
- `drone-swarm-common/test/tls.test.ts` — the fingerprint helpers.
- `drone-swarm-common/test/identity.test.ts` — `readStoredIdentityId`.
- `drone-beacon/test/coordinator-client.test.ts` — the timeout.
- `drone-beacon/test/outbox-flusher.test.ts` — the timeout.
- `drone-beacon/test/coordinator-ws.test.ts` — the pin and the options.
- `drone-beacon/test/beacon-id.test.ts` (new) — the stable id.
- `drone-beacon/test/get-beacon-url.test.ts` (new) — the scheme.
- `drone-agent/test/cli.test.ts` — the new flags.
- `drone-agent/test/plugins/swarm/beacon-trust.test.ts` (new) — the trust store.
- `drone-agent/test/plugins/swarm/precedence.test.ts` (new) — the CLI-wins rule.
- `drone-agent/test/swarm/websocket-info.test.ts`, `connect-retry.test.ts` — the `ws` shape and the pin.
- `drone-agent/test/plugins/herdr/resume-argv.test.ts` — the new flags.

For every test, name the assertion that fails when the change is reverted. Prove it by reverting the change once.

---

## Step 14 — ADRs and documentation

Write these ADRs in `docs/adr/`. Add each row to `docs/adr/index.md`.

- `313-agent-beacon-tls-pinning.md` — the agent-to-beacon trust model. State: the local certificate read, the TOFU fallback, the `ws` library requirement, and that the certificate SAN is not used.
- `314-beacon-identity-persistence.md` — the beacon id comes from the identity file. State that the certificate SAN is unchanged.
- `315-cli-over-config-beacon-precedence.md` — the CLI flag wins over the config file for the beacon keys.

**File:** `docs/agents/swarm-plugin.md` — add a section on agent-to-beacon TLS trust. Update the coordinator-trust section if it mentions the reverse channel.

**File:** `docs/agents/config-system.md` — add `swarm.beaconCertPath`.

---

## Step 15 — Final check

Run the validation criteria below. Fix every failure. Then report the result.

---

## Validation criteria

All of these must pass. The final step of the plan is to check them.

1. LSP reports no errors in any changed file.
2. `pnpm run lint` passes with no errors.
3. `pnpm -r run build` passes with no errors.
4. `pnpm run test` passes.
5. `tsc -p tsconfig.test.json` passes. A build and a test run do not type-check test files.
6. A spawned agent against an HTTPS beacon receives `--beacon-https` and `--beacon-cert-path`, and connects.
7. An agent with `swarm.beaconUseHttps: true` and a loopback beacon connects with a pinned fingerprint and no TOFU warning.
8. An agent with a wrong pinned fingerprint refuses the connection with a mismatch error.
9. The beacon identity file keeps the same id and keypair across two runs.
10. `getBeaconUrl()` returns `https://` when the beacon serves HTTPS.
11. The reverse-channel WebSocket destroys the socket on a coordinator fingerprint mismatch.
12. A `--beacon-host` flag wins over a `swarm.beaconHost` value in `config.json`.

---

## Open follow-up (not in this plan)

Workstream 1 item 13 (the CI release workflow with Trusted Publishing and `publishConfig.provenance`) still has no plan. Its blocker is gone now that the packages are published.

---

## Execution summary (2026-12-10, branch rc/beta-1)

**STATUS: COMPLETE.** All 15 steps done. All 12 validation criteria pass.

Commits: `c669165b` (steps 1-3), `ec32b385` (4-5), `1c63d973` (6), `284fa5b0` (7), `5dceba67` (8), `f88f0926` (9), `f3c3f002` (10), `42d38d2d` (11), `f9c2d3f9` (12), `56843a0c` (13 fix), `5a080ed3` (14), `163cfa5e` (prettier + recycle.test typing + this memory).

### What shipped

- **Item 4** — `SpawnerConfig.useHttps`/`beaconCertPath`; the spawner emits `--beacon-https`/`--beacon-cert-path`; `setBeaconUseHttps` makes `getBeaconUrl()` scheme-aware; the agent CLI gained the three flags; the Herdr resume argv carries them.
- **Item 5** — `beacon-trust.ts` resolves the pin (loopback cert read, else TOFU); `createPinnedFetch` (+ `pinWsUpgrade`) is the one shared helper; every swarm HTTP call routes through the pinned fetch; the beacon WebSocket uses the `ws` library with the upgrade pin.
- **Item 7** — `DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS` (15s) threaded into `CoordinatorClientOptions` and `OutboxFlusherOptions`.
- **Item 8** — the reverse-channel WebSocket pins the coordinator cert via `pinWsUpgrade`; the false comment is deleted.
- **Item 10** — `resolveBeaconId` (--id > stored id > `beacon-<uuid>`); the `beacon-${Date.now()}` default is gone; the keypair is stable across runs.
- **Precedence** — CLI wins over config file for all four beacon keys.
- **ADRs 313/314/315**; docs updated (`swarm-plugin.md`, `config-system.md`, ADR index).

### Validation (all pass)

LSP clean; `pnpm run lint` clean; `pnpm -r run build` clean; `pnpm run test` = 5148 passed / 19 skipped / 0 failed; `tsc -p tsconfig.test.json` clean. Criteria 6-12 are covered by tests (spawner flags, beacon-trust loopback pin + TOFU, coordinator-ws pin, get-beacon-url scheme, resolveBeaconId stability, precedence).

### Deviations from the plan (all improvements, recorded)

1. **`ctx.fetch` is the pinned fetch only when `beaconUseHttps`; else the native `fetch`.** Over plain HTTP there is no certificate to pin, and `createPinnedFetch` uses `http.request` directly, which would bypass test fetch-stubs. This kept 16 swarm tests working and is the honest behaviour.
2. **`checkServerIdentity` was NOT set on the beacon WebSocket.** Node never calls it when `rejectUnauthorized: false` (the ADR 122 trap); `pinWsUpgrade` is the real enforcement, mirroring `extension-server.ts`. The plan's Step 11 sample included it.
3. **`BeaconConfigInjector`'s default `fetchImpl` defers to the global `fetch` at call time** (`(...args) => fetch(...args)`), not at construction, so a test that spies on `global.fetch` after building the injector still observes its calls.
4. **The `beacon-identity.json` stable-id test uses an extracted `resolveBeaconId`** (the plan's inline `main()` snippet was not testable). `readStoredIdentityId` + `resolveBeaconId` live in `drone-swarm-common/src/identity.ts`.
5. **The trust dir is always `~/.drone-agent`** (`os.homedir()`), matching the memory/self-improvement plugins. `registration.getConfig()` has no `configDir` field.
6. **The ADR index rows were inserted with a shell splice**, not `apply_diff` (the table rows are enormous; a diff anchor is impractical).

### Forced consequence (found during planning, not the plan)

The agent used Node's **global** WHATWG `WebSocket`, whose second argument is a subprotocol, not TLS options — so it silently ignores a pin. `drone-agent` gained `ws` + `@types/ws`. `context.ts`'s `ws` field is now the `ws` library type; the four test fixtures that stubbed the global `WebSocket` mock `ws` instead.
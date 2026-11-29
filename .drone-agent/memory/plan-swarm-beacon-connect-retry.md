---
key: plan-swarm-beacon-connect-retry
tags: []
created: 2026-11-29T19:37:58.629Z
updated: 2026-11-29T19:37:58.629Z
---

# Plan: retry the beacon connection in the swarm plugin

## Goal

The swarm plugin must keep swarm functionality OFF when it cannot reach the
beacon. But it must RETRY the connection. It must turn swarm functionality ON
when the connection succeeds. Today the plugin gives up after one failed
`POST /agents` and never tries again.

## Problem (current code)

File: `drone-agent/src/plugins/swarm/index.ts`, in `register()`.

1. It sends one `POST ${baseUrl}/agents`.
2. If the fetch throws, it logs "Failed to register with beacon ... Swarm
   features will be disabled." and returns early.
3. The early return skips: the prompt fragments, the capability offer, the
   persona/skill providers, the hooks, the slash commands, the tools, the
   heartbeat, and the shutdown hook.
4. A non-2xx response is wrongly treated as success. The code logs "Registered
   with beacon" even when `regRes.ok` is false.

## Key facts about the engine

- Registration is LIVE. The engine does not freeze or snapshot anything at
  `initialize()`. A plugin that keeps its `registration` handle can call
  `registerTool`, `registerPromptFragment`, `registerSlashCommand`, `offer`,
  and `hooks.*` later in the process lifetime. The engine picks them up.
- `offer` is one-shot for each plugin id. A second `offer` throws.
- A duplicate tool name or fragment key throws.
- Tools are registered UNMOUNTED. The LLM cannot see them until something
  mounts them.
- The host runs `onPluginsLoaded` and then `onSessionStart`, after
  `initialize()` returns. `index.tsx` lines ~348 and ~363.

## Decisions (locked with the user)

- Q1: The `swarm` capability is ALWAYS offered. It only exposes
  `getBeaconUrl`, `getAgentId`, `registerWsHandler`, and `runImport`. It is
  harmless when the beacon is offline. Consumers (`extensions`, `search`,
  `herdr`) get a stable handle immediately.
- Q2: Register EVERYTHING at `register()` time. Gate only NETWORK calls on
  connectivity. Do not use a late `activate()` step. Rely on auto-hiding:
  the fragments self-hide when empty, the tools stay unmounted, and the
  providers return empty maps.
- Q3: The connection trigger is a successful `POST /agents`. Extract one
  function `connectToBeacon(ctx)`. It runs this sequence:
  `POST /agents` -> `reloadFromBeacon` -> `registerSwarmSession` ->
  `refreshSwarmInfo` -> `connectWebSocket`.
  `onPluginsLoaded` calls it once. On failure, start a backoff retry timer.
  Stop the timer on the first success. ALSO add `reloadFromBeacon` to the
  WebSocket `onopen` handler. This fixes stale providers after a beacon
  restart.
- Q4: Backoff is `delay = min(1000 * 2^attempt, 15 * 60 * 1000)`. Retry
  forever. Reset the attempt counter on success. A non-2xx `/agents` response
  is a FAILURE (retry it). Do not add new `swarm.*` config keys. Hardcode the
  retry parameters. Clear the timer in `onShutdown`. Guard the retry against
  `ctx.shuttingDown`. Do not `unref()` the timer, but clear it on shutdown.
- Q5: Logging only. First failure is `warn`. Later failures are `info`. One
  `info` on success. Do not emit a TUI notice.

## Module graph (no import cycles)

- `connect.ts` (NEW) imports: `providers.ts`, `swarm-info.ts`, `websocket.ts`,
  `tools-coordinator-trust.ts`, `context.ts`, `drone-core`.
- `hooks.ts` imports: `connect.ts`, `websocket.ts` (only `buildWsUrl`),
  `config.ts`, `context.ts`, `drone-core`.
- `heartbeat.ts` imports: `hooks.ts` (`flushEventBuffer`), `connect.ts`
  (`cancelConnectRetry`), `config.ts`, `context.ts`, `drone-core`.
- `websocket.ts` imports: `providers.ts` (`reloadFromBeacon`, NEW),
  `swarm-info.ts`, `fragment-messages.ts`, `context.ts`, `drone-core`.

`connect.ts` must NOT import `hooks.ts`. That is why
`buildSessionSnapshot` and `registerSwarmSession` move from `hooks.ts` to
`connect.ts`.

## Step 1 — Add connection state to SwarmContext

File: `drone-agent/src/plugins/swarm/context.ts`.

Add three fields to the `SwarmContext` interface:

```ts
/** True when the host says this agent was spawned by the swarm. */
interactive: boolean;
/** Number of failed connect attempts since the last success. */
connectRetryAttempts: number;
/** Pending connect-retry timer, or null. */
connectRetryTimer: NodeJS.Timeout | null;
```

Add the initial values in `createSwarmContext`:

```ts
    interactive: false,
    connectRetryAttempts: 0,
    connectRetryTimer: null,
```

Agent: `code`. Depends on: none.

## Step 2 — Create connect.ts

File: `drone-agent/src/plugins/swarm/connect.ts` (NEW).

Move `buildSessionSnapshot` and `registerSwarmSession` here from `hooks.ts`
(copy the bodies unchanged). Add the connection and retry functions.

```ts
/**
 * Beacon connection lifecycle for the swarm plugin.
 *
 * `connectToBeacon` runs one full connection attempt. `connectWithRetry` runs
 * one attempt and, on failure, schedules exponential-backoff retries until the
 * first success. Swarm content stays empty while the beacon is down: the
 * fragments self-hide, the tools stay unmounted, and the providers stay empty.
 */

import type { DroneSessionSnapshot } from 'drone-core';
import { EXTENSION_PROTOCOL_VERSION } from 'drone-core';
import type { SwarmContext } from './context.js';
import { reloadFromBeacon } from './providers.js';
import { refreshSwarmInfo } from './swarm-info.js';
import { connectWebSocket } from './websocket.js';
import { surfacePendingCoordinatorTrust } from './tools-coordinator-trust.js';

/** Base delay for the connect-retry backoff. It doubles on each attempt. */
export const CONNECT_RETRY_BASE_MS = 1000;
/** Maximum delay for the connect-retry backoff. Matches the WS reconnect cap. */
export const CONNECT_RETRY_MAX_MS = 15 * 60 * 1000;

interface CoordinatorTrustReport {
  fingerprintTrusted: boolean;
  beaconApproved: boolean;
  pendingFingerprint: string | null;
  verificationCode: string | null;
}

/**
 * Register the agent session with the beacon. Return false on a transport
 * error OR a non-2xx response. Both mean "not connected".
 */
async function registerAgentWithBeacon(ctx: SwarmContext): Promise<boolean> {
  const { baseUrl, sessionId, registration } = ctx;
  try {
    const regRes = await fetch(`${baseUrl}/agents`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: sessionId, personaId: null }),
    });
    if (!regRes.ok) {
      registration.logger.info(
        `Beacon registration rejected with status ${regRes.status}`
      );
      return false;
    }
    const regData = (await regRes.json().catch(() => null)) as {
      coordinatorTrust?: CoordinatorTrustReport;
    } | null;
    const trust = regData?.coordinatorTrust;
    if (trust && (!trust.fingerprintTrusted || !trust.beaconApproved)) {
      await surfacePendingCoordinatorTrust(baseUrl, registration);
    }
    return true;
  } catch (err) {
    registration.logger.info(`Beacon registration attempt failed: ${err}`);
    return false;
  }
}

// buildSessionSnapshot(ctx, interactive) — moved here from hooks.ts, unchanged.
// registerSwarmSession(ctx, interactive) — moved here from hooks.ts, unchanged.

/**
 * Run one full connection attempt. On success the WebSocket owns reconnect
 * from here. On failure the caller decides whether to retry.
 */
export async function connectToBeacon(ctx: SwarmContext): Promise<boolean> {
  if (!(await registerAgentWithBeacon(ctx))) {
    return false;
  }
  await reloadFromBeacon(ctx);
  await registerSwarmSession(ctx, ctx.interactive);
  void refreshSwarmInfo(ctx.swarmInfo, ctx.baseUrl, ctx.registration.logger);
  connectWebSocket(ctx);
  return true;
}

/**
 * Schedule the next connect attempt. Do nothing while shutting down, or when
 * a retry is already pending. The delay is capped. The loop retries forever:
 * a beacon that comes back must be picked up, and a live agent must not be
 * stranded.
 */
export function scheduleConnectRetry(ctx: SwarmContext): void {
  if (ctx.shuttingDown || ctx.connectRetryTimer) {
    return;
  }
  const delay = Math.min(
    CONNECT_RETRY_BASE_MS * Math.pow(2, ctx.connectRetryAttempts),
    CONNECT_RETRY_MAX_MS
  );
  ctx.connectRetryAttempts++;
  ctx.connectRetryTimer = setTimeout(() => {
    ctx.connectRetryTimer = null;
    void connectWithRetry(ctx);
  }, delay);
}

/** Cancel a pending connect retry. Use on shutdown and on session recycle. */
export function cancelConnectRetry(ctx: SwarmContext): void {
  if (ctx.connectRetryTimer) {
    clearTimeout(ctx.connectRetryTimer);
    ctx.connectRetryTimer = null;
  }
}

/**
 * Run one attempt and schedule a retry on failure. The first failure logs a
 * warning. Later failures log at info. The success logs at info once.
 */
export async function connectWithRetry(ctx: SwarmContext): Promise<void> {
  const isFirstAttempt = ctx.connectRetryAttempts === 0;
  const ok = await connectToBeacon(ctx);
  if (ok) {
    ctx.connectRetryAttempts = 0;
    ctx.registration.logger.info('Connected to beacon');
    return;
  }
  if (isFirstAttempt) {
    ctx.registration.logger.warn(
      `Swarm features are disabled until the beacon at ${ctx.baseUrl} is reachable. Retrying.`
    );
  } else {
    ctx.registration.logger.info('Beacon still unreachable. Retrying.');
  }
  scheduleConnectRetry(ctx);
}
```

Note: `buildSessionSnapshot` needs `EXTENSION_PROTOCOL_VERSION` and
`registration.listPlugins()` / `registration.listMountedTools()`. Keep the
body exactly as it is in `hooks.ts` today.

Agent: `code`. Depends on: Step 1.

## Step 3 — Update websocket.ts

File: `drone-agent/src/plugins/swarm/websocket.ts`.

3a. Add the import:

```ts
import { reloadFromBeacon } from './providers.js';
```

3b. In `connectWebSocket`, add a guard at the top of the `try` block. Do not
open a second socket when one is already live:

```ts
if (ctx.ws && ctx.ws.readyState !== WebSocket.CLOSED) {
  return;
}
ctx.ws = new WebSocket(wsUrl);
```

3c. In `ctx.ws.onopen`, add a provider reload after `refreshSwarmInfo`:

```ts
void refreshSwarmInfo(ctx.swarmInfo, ctx.baseUrl, registration.logger);
void reloadFromBeacon(ctx);
```

This fixes stale providers after a beacon restart.

Agent: `code`. Depends on: none.

## Step 4 — Update hooks.ts

File: `drone-agent/src/plugins/swarm/hooks.ts`.

4a. Delete `buildSessionSnapshot` and `registerSwarmSession` from this file.
They now live in `connect.ts`.

4b. Remove the imports that are no longer used here:
`reloadFromBeacon`, `connectWebSocket`, `refreshSwarmInfo`,
`surfacePendingCoordinatorTrust`, `EXTENSION_PROTOCOL_VERSION`,
`DroneSessionSnapshot`. Add:

```ts
import { connectWithRetry, cancelConnectRetry } from './connect.js';
```

Keep `buildWsUrl` from `websocket.js`.

4c. Change `registerHooks` to drop the `interactive` parameter. Read
`ctx.interactive` instead. Change the `onPluginsLoaded` body to call
`connectWithRetry`:

```ts
export function registerHooks(
  ctx: SwarmContext,
  configCap: DroneConfigCapability | undefined,
  beaconConfigInjector: BeaconConfigInjector | null
): void {
  const { registration } = ctx;

  registration.hooks.onPluginsLoaded(async () => {
    await connectWithRetry(ctx);

    // Register HTTP storage engines for swarm-scoped insights and principles.
    const selfImprovementCap =
      registration.request<DroneSelfImprovementCapability>('self-improvement');
    if (selfImprovementCap) {
      registerStorageEngines(ctx, selfImprovementCap);
    } else {
      registration.logger.warn(
        'self-improvement capability not available; swarm insight/principle storage will not be registered'
      );
    }
  });

  // ...the other hooks are unchanged...
}
```

4d. Replace the body of `recycleSwarmSession` after the state resets. Unify it
with the connect path:

```ts
export async function recycleSwarmSession(
  ctx: SwarmContext,
  registration: DronePluginRegistration,
  newSessionId: string
): Promise<void> {
  const previousSessionId = ctx.sessionId;
  ctx.sessionId = newSessionId;
  ctx.wsUrl = buildWsUrl(ctx.baseUrl, newSessionId);
  ctx.currentCorrelationId = null;
  ctx.eventBuffer.length = 0;
  registration.logger.info(
    `Swarm session recycle: ${previousSessionId} → ${newSessionId}`
  );

  cancelConnectRetry(ctx);
  if (ctx.ws) {
    ctx.ws.close();
    ctx.ws = null;
  }
  ctx.wsReconnectAttempts = 0;
  await connectWithRetry(ctx);
}
```

Agent: `code`. Depends on: Step 2.

## Step 5 — Update heartbeat.ts

File: `drone-agent/src/plugins/swarm/heartbeat.ts`.

Add the import:

```ts
import { cancelConnectRetry } from './connect.js';
```

In `registerShutdown`, inside the `onShutdown` callback, cancel the connect
retry together with the intervals. `ctx.shuttingDown = true` is already set
first, so no new retry can start:

```ts
ctx.shuttingDown = true;
clearInterval(heartbeatInterval);
clearInterval(swarmInfoInterval);
cancelConnectRetry(ctx);
if (ctx.ws) ctx.ws.close();
```

Agent: `code`. Depends on: Step 2.

## Step 6 — Update index.ts

File: `drone-agent/src/plugins/swarm/index.ts`.

6a. Delete the whole `try { POST /agents ... } catch { ...; return; }` block
(lines ~158-181). Do not return early. The `surfacePendingCoordinatorTrust`
call and the "Registered with beacon" log move into `connect.ts`.

6b. Create the context, then set the interactive flag:

```ts
const ctx = createSwarmContext(
  baseUrl,
  sessionId,
  registration,
  wsUrl,
  localAddress
);
ctx.interactive = runtimeInfo?.swarmSpawned === true;
```

Note: `runtimeInfo` is read a little later in the current file. Move the
`const runtimeInfo = registration.request<...>('runtime');` line up, before
the `ctx` creation. It has no side effects.

6c. Move the `sessionImportConfig` and `getContextWindowTokens` declarations
up, before the capability `offer`. The `runImport` closure needs them. This
avoids a temporal-dead-zone read.

6d. Keep the capability `offer` unchanged in content, but it now always runs.

6e. Change the `registerHooks` call to drop the 4th argument:

```ts
registerHooks(ctx, configCap, beaconConfigInjector);
```

6f. Keep all other registrations unconditional: the four prompt fragments,
the memory retriever, the persona and skill providers, the persona-change
hook, the `onSessionStart` hook, the config injector, the two slash commands
plus the trust command, the 14 tools, the heartbeat, the swarm-info interval,
and `registerShutdown`.

6g. Keep one startup log line before the first connect attempt:

```ts
registration.logger.info(
  `Connecting to beacon at ${baseUrl} (session: ${sessionId})`
);
```

Agent: `code`. Depends on: Steps 1-5.

## Step 7 — Update tests

7a. File: `drone-agent/test/swarm/session-snapshot.test.ts`.
Change the import of `buildSessionSnapshot` and `registerSwarmSession` from
`hooks.js` to `connect.js`.

7b. File: `drone-agent/test/swarm-coordinator-trust.test.ts`.
The test "surfaces pending gate halves on connect" must now drive the
`onPluginsLoaded` hook. The `POST /agents` call moved out of `register()`.
Capture `onPluginsLoaded` in `createRegistrationCapture`, then call it:

```ts
  let onPluginsLoaded: (() => Promise<void>) | undefined;
  // inside the registration literal:
  hooks: {
    // ...
    onPluginsLoaded: cb => {
      onPluginsLoaded = cb;
    },
    // ...
  }
  // in the test, after plugin.register(registration):
  await onPluginsLoaded?.();
```

7c. File: `drone-agent/test/plugins/swarm/connect-retry.test.ts` (NEW).
Add a registration capture that records tools, fragments, slash commands,
offers, and captures `onPluginsLoaded` and `onShutdown`. Stub `fetch` and
`WebSocket` (see `test/swarm/websocket-info.test.ts` for the `FakeWebSocket`
pattern). Add these tests:

1. Registers the full surface while the beacon is unreachable.
   `fetch` rejects. Call `plugin.register(registration)`. Assert: one offer;
   four fragments (`status`, `identity`, `fragments.header`,
   `fragments.footer`); three slash commands; fourteen tools. No throw.
2. Retries with backoff and connects on success. Use `vi.useFakeTimers()`.
   `fetch` rejects on the first `/agents` call and succeeds after. Run
   `onPluginsLoaded`. Assert one `/agents` call. Advance the timers by
   `CONNECT_RETRY_BASE_MS`. Assert `/personas`, `/skills`, and
   `/sync/sessions/register` were fetched, a `WebSocket` was constructed, and
   `ctx.connectRetryTimer` is null.
3. Treats a non-2xx `/agents` response as a failure. Return
   `{ ok: false, status: 503 }`. Assert a retry timer is scheduled.
4. Caps the backoff at `CONNECT_RETRY_MAX_MS`. Drive many failures. Advance
   the timers by 15 minutes and assert an attempt still happens.
5. Does not retry after shutdown. Run `onPluginsLoaded` with `/agents`
   failing. Run `onShutdown`. Advance the timers. Assert no further `/agents`
   calls.
6. Does not schedule a retry while shutting down. Set `ctx.shuttingDown =
true`. Call `connectWithRetry(ctx)`. Assert `ctx.connectRetryTimer` is
   null.

7d. File: `drone-agent/test/swarm/websocket-info.test.ts`.
Add one test: after `ws.emitOpen()`, `fetch` is called with `/personas` and
`/skills`. This proves the onopen reload.

Agent: `code`. Depends on: Steps 2-6.

## Step 8 — Update docs

8a. File: `docs/agents/swarm-plugin.md`.
Add a short section "Beacon connection lifecycle and retry". State:

- The plugin registers its full surface at load time. It never disables
  itself permanently.
- One `POST /agents` gates the connection. On failure the plugin retries
  with exponential backoff (`1s` to `15min`), forever.
- On the first success the WebSocket owns reconnect.
- The WebSocket `onopen` reloads the personas and skills.
- The capability is always offered. The fragments self-hide while empty.

Search the file for "disabled" and "Swarm features" and correct any stale
statement.

8b. File: `docs/adr/283-swarm-beacon-connect-retry.md` (NEW).
Write an ADR. Record the decision: always register the swarm surface, gate
only network calls, retry the beacon connection with backoff, and reload
providers on WebSocket reconnect. Use the format of the other ADRs.

Agent: `code`. Depends on: Steps 2-7.

## Step 9 — Review

Agent: `review`. Depends on: Steps 1-8.
Check: no import cycle; no duplicate registration on a retried connect; the
retry timer is cleared on shutdown; the WS socket guard is correct; the
`interactive` flag has one source of truth.

## Step 10 — Check the work against the validation criteria

Agent: `code`. Depends on: Steps 1-9.
Run each check below. Fix every failure. Report the result.

## Validation criteria

1. LSP diagnostics are clean. Use `lsp__get_diagnostics`. No errors and no
   warnings. This includes test files.
2. `pnpm -r run build` passes with zero errors.
3. `pnpm run lint` passes with zero errors. Remember: prettier reformats the
   files. Re-read a file before you edit it again after a lint run.
4. `pnpm run test` passes. All tests are green, including the new
   `connect-retry.test.ts`.
5. The new code is covered by unit tests. Every new function in `connect.ts`
   has a test.
6. No dead code. No unused imports. No fluff comments.
7. Prove the retry works. Break the beacon on purpose in a test and confirm
   the plugin reconnects when the beacon returns.

## Completion summary (2026-11-29, branch `feat/swarm-beacon-connect-retry`)

All ten steps executed. Commits: `cc6c84ec` (feat + tests), `05fcbe36`
(docs). Validation: LSP clean, `pnpm -r run build` ✓, `pnpm run lint` ✓,
`pnpm run test` ✓ (364 files / 4772 tests pass).

### What changed

- **Step 1** — `context.ts`: added `interactive`, `connectRetryAttempts`,
  `connectRetryTimer` to `SwarmContext` and their defaults.
- **Step 2** — new `connect.ts`: moved `buildSessionSnapshot` /
  `registerSwarmSession` from `hooks.ts`; added `registerAgentWithBeacon`,
  `connectToBeacon`, `scheduleConnectRetry`, `cancelConnectRetry`,
  `connectWithRetry`, and the `CONNECT_RETRY_BASE_MS` / `CONNECT_RETRY_MAX_MS`
  constants.
- **Step 3** — `websocket.ts`: guard against opening a second live socket;
  call `reloadFromBeacon` in `onopen` after `refreshSwarmInfo`.
- **Step 4** — `hooks.ts`: dropped the moved functions and the now-unused
  imports; `registerHooks` lost its `interactive` parameter (reads
  `ctx.interactive`); `onPluginsLoaded` calls `connectWithRetry`;
  `recycleSwarmSession` cancels the retry and reconnects via `connectWithRetry`.
- **Step 5** — `heartbeat.ts`: `onShutdown` calls `cancelConnectRetry`.
- **Step 6** — `index.ts`: removed the early-return `POST /agents` block;
  `runtimeInfo` hoisted above the context; `ctx.interactive` set once;
  `sessionImportConfig` / `getContextWindowTokens` hoisted above the offer;
  every registration now runs unconditionally.
- **Step 7** — tests: `session-snapshot.test.ts` import moved to `connect.js`;
  `swarm-coordinator-trust.test.ts` drives `onPluginsLoaded`;
  `recycle.test.ts` 3-arg `registerHooks`; new
  `test/plugins/swarm/connect-retry.test.ts` (6 tests);
  `websocket-info.test.ts` onopen-reload test.
- **Step 8** — `docs/agents/swarm-plugin.md` lifecycle section;
  new `docs/adr/283-swarm-beacon-connect-retry.md`.
- **Steps 9–10** — review (no import cycle, no duplicate registration, timer
  cleared) and full validation.

### Notes / deviations

- The plan said "four fragments" in test 1; the plugin actually registers
  **five** (`status`, `identity`, `fragments.header`, `fragments.footer`,
  `swarm-memory`). The test asserts the true five-key surface.
- The plan's Step 7c test 5 sketch used a getter (`getOnPluginsLoaded`) that
  returned the callback without invoking it. The implemented helper
  (`runOnPluginsLoaded` / `runOnShutdown`) invokes the callback.
- Test 2 uses `vi.advanceTimersByTimeAsync` (not `advanceTimersByTime`) because
  the retry callback is async.
- Coverage tooling (`@vitest/coverage-v8`) is not installed in this workspace,
  so criterion 5 was verified by symbol/reference audit rather than a coverage
  report: every exported `connect.ts` function is exercised by a test.

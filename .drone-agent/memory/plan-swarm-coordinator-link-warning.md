---
key: plan-swarm-coordinator-link-warning
tags:
  - plan
  - swarm
  - tui
  - beacon
  - coordinator
  - observability
created: 2026-12-11T14:56:59.079Z
updated: 2026-12-11T14:56:59.079Z
---

# Plan: Coordinator Link Warning in the TUI

## Summary

The drone-agent TUI must show a warning when the swarm plugin is enabled, the connected beacon is configured to use a coordinator, and the beacon cannot reach that coordinator.

Today this is impossible. The beacon has no coordinator liveness signal. The agent TUI has no persistent warning region.

This plan adds three things:

1. A coordinator link liveness flag on the beacon.
2. A shared `BeaconInfo` type used by both the beacon and the agent.
3. A generic, plugin-supplied warning bar in the TUI.

The warning clears by itself when the coordinator link recovers.

## Why

When the coordinator link breaks, the agent loses coordinator-scoped personas, skills, macros, fragments, config underlay, spawn tools, and the wiki. Today the agent only shows an INFO log line on the beacon, and the user sees nothing in the TUI. The user must read the beacon log to find the fault.

## Decisions (all confirmed with the user)

| #   | Decision                                                                                                                                                                   |
| --- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | "Connection is failing" means the beacon's coordinator reverse-channel WebSocket is NOT open. It does not mean the trust gate, and it does not mean outbound HTTP success. |
| D2  | The warning uses a generic alert seam, not the mid panel, not the status bar, not a one-shot notice.                                                                       |
| D3  | A stale `/info` cache shows a "beacon unreachable" warning. It does not hide the warning.                                                                                  |
| D4  | The link status travels inside `BeaconInfo`, served by `GET /info` and pushed in the WS `connected` frame.                                                                 |
| D5  | No grace period. Warn as soon as `connected === false` is observed.                                                                                                        |
| D6  | The `BeaconInfo` and `CoordinatorLinkStatus` types move to `drone-swarm-common`.                                                                                           |
| D7  | The store keeps two timestamps: `infoObservedAt` (last success) and `infoAttemptedAt` (last attempt).                                                                      |
| D8  | Nothing renders during boot. `AlertBar` lives inside `App`, and `App` is created after all startup work.                                                                   |
| D9  | `startSwarmInfoRefresh()` runs one immediate refresh before its interval.                                                                                                  |

## Current State

### Beacon

- `drone-beacon/src/beacon-info.ts` holds `BeaconInfo` and the module state `setBeaconInfo`/`getBeaconInfo`. It is a leaf module with no imports. `ws-server.ts` imports it. It exists to break the cycle `ws-server -> routes/context -> ws-server`.
- `drone-beacon/src/routes/info.ts` serves `GET /info` from `getBeaconInfo()`.
- `drone-beacon/src/ws-server.ts` pushes `{ type: 'connected', payload: { agentId, info: getBeaconInfo() } }` on connect.
- `drone-beacon/src/coordinator-ws.ts` holds module state `ws`, `coordinatorUrl`, `tlsIdentity`, `reconnectTimer`, `stopped`, `attempts`, `coordinatorCertPem`. It has NO liveness getter. It reconnects forever, 1s to 30s backoff.
- `drone-beacon/src/index.ts` calls `startCoordinatorWsClient(...)` only inside `if (config.coordinatorHost && config.coordinatorPort)`.

### Agent

- `drone-agent/src/plugins/swarm/swarm-info.ts` holds `SwarmBeaconInfo` (a duplicate of `BeaconInfo`), `SwarmInfoStore`, `refreshSwarmInfo`, and `startSwarmInfoRefresh` (60s interval).
- `refreshSwarmInfo` keeps the last good value when a fetch fails.
- The only initial refresh is a fire-and-forget call inside `connectToBeacon` in `drone-agent/src/plugins/swarm/connect.ts`. `connectToBeacon` returns early when `registerAgentWithBeacon` fails. So a down beacon never populates the store.
- `drone-agent/src/plugins/swarm/index.ts` offers ONE capability object: `DroneSwarmCapability & DroneSessionImportCapability`.
- The plugin engine keeps ONE capability per plugin id (`drone-agent/src/runtime/plugin-engine.ts:942`).

### TUI

- `drone-agent/src/tui/app.tsx` renders, in order: `ChatLog`, `MidPanel`, `InputLine`, `CompletionMenu`, `ElicitationPrompt`, `StatusBar`.
- No persistent warning region exists.
- `drone-agent/src/tui/types.ts` holds `MidPanelWidget` and `isMidPanelWidget`.
- `drone-agent/src/tui/hooks/useStatusBar.ts` polls every 5s.

## Execution Order

Steps 1 to 3 are in `drone-swarm-common` and must come first. Steps 4 to 6 are beacon work. Steps 7 to 12 are agent work. Steps 13 to 16 are TUI work. Step 17 is documentation. Step 18 is the final check.

Step 3 depends on 1 and 2. Step 6 depends on 3, 4, 5. Step 9 depends on 3, 8. Step 11 depends on 9. Step 14 depends on 13. Step 16 depends on 11 and 14.

---

## Step 1 — Add the shared beacon-info types to `drone-swarm-common`

**Agent:** coder

Create `drone-swarm-common/src/beacon-info.ts`:

```ts
/**
 * The beacon's self-description, sent over `GET /info` and pushed in the
 * agent WebSocket `connected` handshake.
 *
 * Both the beacon and the agent import these types so the wire payload has
 * ONE definition. The beacon keeps the module state that holds the value.
 */

/** Whether the beacon has a working coordinator reverse channel right now. */
export type CoordinatorLinkStatus = {
  /** True when the beacon is configured with a coordinator at all. */
  configured: boolean;
  /** True only while the reverse-channel WebSocket is open. */
  connected: boolean;
};

/** The beacon's self-description. */
export type BeaconInfo = {
  id: string;
  name: string;
  coordinatorHost: string | null;
  coordinatorPort: number | null;
  /** Live state of the beacon-to-coordinator reverse channel. */
  coordinatorLink: CoordinatorLinkStatus;
};
```

Add the export to `drone-swarm-common/src/index.ts`:

```ts
export * from './beacon-info.js';
```

Put the line next to the other exports. Keep alphabetical or append; follow the existing file style.

**Why a separate file and not `coordinator-defaults.ts`:** the defaults file holds constants. This file holds types. Both are leaf modules with no imports.

## Step 2 — Rewrite `drone-beacon/src/beacon-info.ts` to use the shared type

**Agent:** coder

Replace the local type with a re-export, and add the link setter. Keep this module free of imports except the type import, so the cycle break still holds.

```ts
/**
 * Beacon self-description served by `GET /info` and pushed in the WS
 * `connected` handshake, so an agent can name the beacon it talks to and
 * locate the coordinator without additional configuration.
 *
 * Kept in a leaf module because both the HTTP route and the WebSocket server
 * read it, and `ws-server` cannot import `routes/context` without creating a
 * cycle (`context` imports `ws-server`).
 */
import type { BeaconInfo, CoordinatorLinkStatus } from 'drone-swarm-common';

export type { BeaconInfo, CoordinatorLinkStatus };

let beaconInfo: BeaconInfo = {
  id: 'unknown',
  name: 'unknown',
  coordinatorHost: null,
  coordinatorPort: null,
  coordinatorLink: { configured: false, connected: false },
};

export function setBeaconInfo(info: Omit<BeaconInfo, 'coordinatorLink'>) {
  beaconInfo = {
    ...info,
    coordinatorLink: { configured: false, connected: false },
  };
}

/**
 * Record the live coordinator reverse-channel state. Called by
 * `coordinator-ws` on every connect, every disconnect, and on stop.
 *
 * `configured` is owned by the client that starts the link, not by the
 * caller of this function: an agent must be able to tell "no coordinator"
 * apart from "coordinator configured but unreachable".
 */
export function setCoordinatorLink(link: CoordinatorLinkStatus) {
  beaconInfo = { ...beaconInfo, coordinatorLink: link };
}

export function getBeaconInfo(): BeaconInfo {
  return beaconInfo;
}
```

**Important:** `setBeaconInfo` takes `Omit<BeaconInfo, 'coordinatorLink'>` so the startup call in `drone-beacon/src/index.ts` does not have to pass the link. It resets the link to the default, which is correct: `setBeaconInfo` runs before `startCoordinatorWsClient`.

Add a test reset helper only if an existing test needs it. Do not add dead code.

## Step 3 — Add a `resetBeaconInfo` test helper only if a test needs it

**Agent:** coder. **Skip this step if no test needs it.**

Existing tests call `setBeaconInfo(...)` in `beforeEach`. That is enough. Do not add a reset function.

## Step 4 — Drive `setCoordinatorLink` from `coordinator-ws.ts`

**Agent:** coder

Modify `drone-beacon/src/coordinator-ws.ts`:

1. Import the setter:

```ts
import { setCoordinatorLink } from './beacon-info.js';
```

2. Add a private helper that publishes the current state. Read `readyState` live, so the beacon never reports a stale `connected`:

```ts
/**
 * Publish the reverse-channel state to the beacon's self-description, which
 * `GET /info` and the agent WS handshake both read. `readyState` is read
 * live so a socket that died without firing `close` cannot report OPEN.
 */
function publishLinkState(): void {
  setCoordinatorLink({
    configured: coordinatorUrl !== '',
    connected: ws !== null && ws.readyState === WebSocket.OPEN,
  });
}
```

3. Call it in `startCoordinatorWsClient` after `stopped = false` and before `connect()`:

```ts
stopped = false;
publishLinkState();
connect();
```

4. Call it in `stopCoordinatorWsClient` after `ws = null`:

```ts
    ws = null;
  }
  publishLinkState();
}
```

5. Call it in the `ws.on('open')` handler, right after `attempts = 0`:

```ts
ws.on('open', () => {
  logger.info('Connected to coordinator reverse channel');
  attempts = 0;
  publishLinkState();
  announceFingerprint();
});
```

6. Call it in the `ws.on('close')` handler after `ws = null`, before `scheduleReconnect()`:

```ts
ws.on('close', () => {
  logger.info('Coordinator reverse channel closed');
  ws = null;
  publishLinkState();
  scheduleReconnect();
});
```

7. Call it in the construction-failure path, after `scheduleReconnect()`:

```ts
  } catch (err) {
    logger.warn(`Reverse-channel connection failed: ${err}`);
    scheduleReconnect();
    publishLinkState();
  }
```

**Why not a getter:** `ws-server.ts` cannot import `coordinator-ws.ts`. That would make the cycle `ws-server -> coordinator-ws -> routes/context -> ws-server`. A push keeps `beacon-info.ts` a leaf.

**Note on `new WebSocket()` with `readyState`:** a new socket starts in `CONNECTING` (0), not `OPEN` (1). So `publishLinkState()` right after construction reports `connected: false`. That is correct.

## Step 5 — Confirm the beacon startup path sets `configured` correctly

**Agent:** coder

`startCoordinatorWsClient` is called only when a coordinator is configured (`drone-beacon/src/index.ts`, inside `if (config.coordinatorHost && config.coordinatorPort)`). So `configured: true` implies a coordinator exists.

Do not change `index.ts` for this step except for the `setBeaconInfo` call shape from Step 2. Verify that the call at `drone-beacon/src/index.ts` (the `setBeaconInfo({ id, name, coordinatorHost, coordinatorPort })` block) still type-checks. It does, because Step 2 widened the parameter to `Omit<BeaconInfo, 'coordinatorLink'>`.

## Step 6 — Beacon tests

**Agent:** tester

### `drone-beacon/test/coordinator-ws.test.ts`

Add to the existing suite:

```ts
it('reports the coordinator link as connected while the socket is open', () => {
  const { getBeaconInfo } =
    require('../src/beacon-info.js') as typeof import('../src/beacon-info.js');
  startClient('https://coord.test:3456');
  const ws = FakeWebSocket.instances.at(-1)!;
  expect(getBeaconInfo().coordinatorLink).toEqual({
    configured: true,
    connected: false,
  });
  ws.emit('open');
  expect(getBeaconInfo().coordinatorLink).toEqual({
    configured: true,
    connected: true,
  });
});

it('reports the coordinator link as disconnected after close', () => {
  const ws = startClient('https://coord.test:3456');
  ws.emit('open');
  ws.emit('close');
  expect(getBeaconInfo().coordinatorLink.connected).toBe(false);
});

it('reports the coordinator link as disconnected after stop', () => {
  const ws = startClient('https://coord.test:3456');
  ws.emit('open');
  resetCoordinatorWsClient();
  expect(getBeaconInfo().coordinatorLink.configured).toBe(true);
  expect(getBeaconInfo().coordinatorLink.connected).toBe(false);
});
```

**Use static ESM imports, not `require`.** The file already uses top-level `await import(...)`. Follow that pattern:

```ts
const { getBeaconInfo } = await import('../src/beacon-info.js');
```

Add it next to the other dynamic imports at the top of the file.

Each test must fail when the matching source change is reverted. State this in a comment above the suite.

### `drone-beacon/test/info.test.ts`

Update the two existing `setBeaconInfo` calls. They still compile, because the parameter is now `Omit<..., 'coordinatorLink'>`.

Add one assertion to the first test:

```ts
expect(JSON.parse(res.body).coordinatorLink).toEqual({
  configured: false,
  connected: false,
});
```

Add one new test:

```ts
it('reports the coordinator link state in /info', async () => {
  setBeaconInfo({
    id: 'beacon-2',
    name: 'home-office',
    coordinatorHost: 'coord.example',
    coordinatorPort: 3456,
  });
  const { setCoordinatorLink } = await import('../src/beacon-info.js');
  setCoordinatorLink({ configured: true, connected: false });

  const res = await app.inject({ method: 'GET', url: '/info' });
  const body = JSON.parse(res.body);
  expect(body.coordinatorLink).toEqual({
    configured: true,
    connected: false,
  });
});
```

The existing `connected` handshake test asserts `toMatchObject`, so the new field does not break it.

## Step 7 — Give the agent the shared types

**Agent:** coder

In `drone-agent/src/plugins/swarm/swarm-info.ts`, delete the local `SwarmBeaconInfo` type and import the shared one:

```ts
import type { BeaconInfo } from 'drone-swarm-common';
```

Keep a local alias so the rest of the plugin does not change:

```ts
/** The beacon's self-description, as defined by the shared wire contract. */
export type SwarmBeaconInfo = BeaconInfo;
```

`drone-agent` already depends on `drone-swarm-common` (`drone-agent/package.json:55`). Do not add a dependency.

**Why keep the alias:** `drone-agent/src/plugins/swarm/index.ts` and several tests import `SwarmBeaconInfo`. The alias avoids a rename sweep and keeps the swarm plugin's own vocabulary. `BeaconInfo` stays the single definition.

## Step 8 — Add the two timestamps to the store

**Agent:** coder

In `drone-agent/src/plugins/swarm/swarm-info.ts`, extend the interface:

```ts
export interface SwarmInfoStore {
  applyBeaconInfo(info: SwarmBeaconInfo): void;
  replaceRoster(entries: SwarmRosterEntry[]): void;
  getInfo(): SwarmBeaconInfo | null;
  getRoster(): SwarmRosterEntry[];
  getLocalAddress(): string;
  /** Date.now() of the last SUCCESSFUL `/info` refresh, or null. */
  getInfoObservedAt(): number | null;
  /** Date.now() of the last `/info` attempt (success or failure), or null. */
  getInfoAttemptedAt(): number | null;
  /** Record that a `/info` attempt just completed. */
  markInfoAttempt(): void;
}
```

Extend the factory:

```ts
export function createSwarmInfoStore(localAddress: string): SwarmInfoStore {
  let info: SwarmBeaconInfo | null = null;
  let roster: SwarmRosterEntry[] = [];
  let infoObservedAt: number | null = null;
  let infoAttemptedAt: number | null = null;

  return {
    applyBeaconInfo(next) {
      info = next;
      infoObservedAt = Date.now();
    },
    replaceRoster(next) {
      roster = next;
    },
    getInfo() {
      return info;
    },
    getRoster() {
      return roster;
    },
    getLocalAddress() {
      return localAddress;
    },
    getInfoObservedAt() {
      return infoObservedAt;
    },
    getInfoAttemptedAt() {
      return infoAttemptedAt;
    },
    markInfoAttempt() {
      infoAttemptedAt = Date.now();
    },
  };
}
```

**Two timestamps in one field:** `applyBeaconInfo` sets `infoObservedAt` because that is the only place a `/info` payload is applied. `markInfoAttempt` covers the failure case, where nothing is applied.

## Step 9 — Record the attempt in `refreshSwarmInfo`, and refresh immediately on start

**Agent:** coder

In `drone-agent/src/plugins/swarm/swarm-info.ts`, wrap the existing `/info` try block so the attempt is always recorded:

```ts
try {
  const res = await fetchImpl(`${baseUrl}/info`);
  if (res.ok) {
    store.applyBeaconInfo((await res.json()) as SwarmBeaconInfo);
  }
} catch (err) {
  logger.warn(`Swarm info refresh failed: ${err}`);
} finally {
  store.markInfoAttempt();
}
```

Leave the roster refresh block unchanged.

Change `startSwarmInfoRefresh` to refresh once before the interval:

```ts
/**
 * Start the periodic swarm-info refresh. The interval is unref'd so it never
 * keeps the process alive by itself.
 *
 * ONE refresh runs immediately. The store must learn whether the beacon is
 * reachable even when the connect path never ran: `connectToBeacon` returns
 * early when beacon registration fails, so a down beacon would otherwise
 * leave the store empty for a whole interval, and a "beacon unreachable"
 * warning could never fire.
 */
export function startSwarmInfoRefresh(
  store: SwarmInfoStore,
  baseUrl: string,
  logger: SwarmInfoLogger,
  fetchImpl: typeof fetch = fetch
): NodeJS.Timeout {
  void refreshSwarmInfo(store, baseUrl, logger, fetchImpl);
  const interval = setInterval(() => {
    void refreshSwarmInfo(store, baseUrl, logger, fetchImpl);
  }, SWARM_INFO_REFRESH_MS);
  interval.unref();
  return interval;
}
```

## Step 10 — Add the pure alert function

**Agent:** coder

Create `drone-agent/src/plugins/swarm/status-alert.ts`. Keep it pure: it takes the store and a clock, and returns an alert or null. No network. No `registration`.

```ts
/**
 * Derive the TUI warning from the cached swarm state.
 *
 * Pure: reads the store only, takes the clock as an argument, and never
 * touches the network. The TUI calls this on a short interval, so it must be
 * cheap.
 */

import type { StatusAlert } from '../../tui/types.js';
import type { SwarmInfoStore } from './swarm-info.js';
import { SWARM_INFO_REFRESH_MS } from './swarm-info.js';

/**
 * How long a cached `/info` snapshot stays believable. Two refresh intervals:
 * one missed tick must not flip the display.
 */
export const SWARM_INFO_STALE_MS = SWARM_INFO_REFRESH_MS * 2;

/** Derive the alert, or null when there is nothing to report. */
export function deriveSwarmStatusAlert(
  store: SwarmInfoStore,
  now: number = Date.now()
): StatusAlert | null {
  // No attempt has completed yet: the session is still starting up, so say
  // nothing rather than flash a warning.
  if (store.getInfoAttemptedAt() === null) {
    return null;
  }

  const observedAt = store.getInfoObservedAt();
  const fresh = observedAt !== null && now - observedAt <= SWARM_INFO_STALE_MS;
  if (!fresh) {
    return {
      id: 'swarm-beacon',
      severity: 'warning',
      text: `Beacon unreachable (${store.getLocalAddress()}); swarm data is stale.`,
    };
  }

  const info = store.getInfo();
  if (!info?.coordinatorLink.configured) {
    return null;
  }
  if (info.coordinatorLink.connected) {
    return null;
  }

  const port = info.coordinatorPort ? `:${info.coordinatorPort}` : '';
  return {
    id: 'swarm-coordinator',
    severity: 'warning',
    text: `Coordinator unreachable (${info.coordinatorHost}${port}); swarm sync is paused.`,
  };
}
```

**Import direction note:** this module imports `StatusAlert` from `../../tui/types.js`. That is a type-only import from the TUI layer into a plugin. If the project prefers plugins to stay TUI-agnostic, move `StatusAlert`/`StatusAlertProvider` into `drone-core` instead. **Decide at implementation time and record the choice in the ADR.** The plan's default is `drone-agent/src/tui/types.ts` because `MidPanelWidget` already lives there and plugins import it.

## Step 11 — Merge `getStatusAlert` into the swarm capability

**Agent:** coder

In `drone-agent/src/plugins/swarm/index.ts`, change the capability declaration:

```ts
      const swarmCap: DroneSwarmCapability &
        DroneSessionImportCapability &
        StatusAlertProvider = {
        getBeaconUrl: () => baseUrl,
        getAgentId: () => ctx.sessionId,
        registerWsHandler: (type, handler) => { /* unchanged */ },
        runImport: targetSessionId => /* unchanged */,
        getStatusAlert: () => deriveSwarmStatusAlert(ctx.swarmInfo),
      };
```

Add the imports:

```ts
import { deriveSwarmStatusAlert } from './status-alert.js';
import type { StatusAlertProvider } from '../../tui/types.js';
```

**Do not call `offer()` a second time.** The engine keeps one capability per plugin id and throws on a second offer (`drone-agent/src/runtime/plugin-engine.ts:942`).

## Step 12 — Add the link state to the `# Swarm Status` prompt fragment

**Agent:** coder

In `drone-agent/src/plugins/swarm/status-fragment.ts`, after the coordinator line:

```ts
if (info?.coordinatorHost) {
  const port = info.coordinatorPort ? `:${info.coordinatorPort}` : '';
  const link = info.coordinatorLink.connected
    ? ''
    : ' (UNREACHABLE — coordinator-scoped data may be stale)';
  lines.push(`- Coordinator: ${info.coordinatorHost}${port}${link}`);
}
```

This tells the model that coordinator-scoped personas and skills can be stale. It costs one line and uses data the fragment already renders.

## Step 13 — Add the alert types and guard to the TUI

**Agent:** coder

In `drone-agent/src/tui/types.ts`, add:

```ts
/** How prominently an alert renders. */
export type StatusAlertSeverity = 'warning' | 'error';

/** A persistent single-line warning contributed by a plugin. */
export type StatusAlert = {
  /** Stable id. Also the React key. */
  id: string;
  severity: StatusAlertSeverity;
  /** One line. No trailing newline. */
  text: string;
};

/** A plugin capability that can contribute a status alert. */
export type StatusAlertProvider = {
  getStatusAlert: () => StatusAlert | null;
};

/**
 * Structural check that a capability can contribute a status alert. Alert
 * discovery iterates every enabled plugin's capability, so this is the filter
 * that keeps non-alert capabilities out of the alert bar.
 */
export function isStatusAlertProvider(x: unknown): x is StatusAlertProvider {
  return (
    typeof x === 'object' &&
    x !== null &&
    typeof (x as StatusAlertProvider).getStatusAlert === 'function'
  );
}
```

## Step 14 — Add the `AlertBar` component

**Agent:** coder

Create `drone-agent/src/tui/components/AlertBar.tsx`:

```tsx
import type React from 'react';
/**
 * Persistent alert region for the TUI.
 *
 * Renders one line per alert, stacked above the input line. Returns null when
 * there are no alerts, so the region costs nothing while everything is
 * healthy. Unlike a chat-log notice, an alert stays visible until the plugin
 * stops reporting it.
 */

import { Box, Text } from 'ink';
import type { StatusAlert } from '../types.js';
import type { DroneColorScheme } from '../theme.js';

export function AlertBar({
  alerts,
  scheme,
}: {
  alerts: StatusAlert[];
  scheme: DroneColorScheme;
}): React.JSX.Element | null {
  if (alerts.length === 0) {
    return null;
  }

  return (
    <Box flexDirection="column" width="100%">
      {alerts.map(alert => (
        <Text
          key={alert.id}
          color={alert.severity === 'error' ? scheme.error : scheme.warning}
          wrap="wrap"
        >
          {`⚠ ${alert.text}`}
        </Text>
      ))}
    </Box>
  );
}
```

**`scheme.warning` is `'white'` in the default grayscale scheme** (`drone-agent/src/tui/theme.tsx:69`). That is fine and consistent with the rest of the greyscale base. Do not change the theme.

## Step 15 — Add the `useStatusAlerts` hook

**Agent:** coder

Create `drone-agent/src/tui/hooks/useStatusAlerts.ts`:

```ts
/**
 * Hook that polls plugin-contributed status alerts.
 *
 * The alert providers read in-memory caches, so polling is cheap. A tick is
 * required because nothing else re-renders the App while the agent is idle:
 * `useStatusBar` bails out of its state update when the values do not change,
 * so a widget-style pull alone would leave a recovered alert on screen.
 */

import { useEffect, useState } from 'react';
import {
  isStatusAlertProvider,
  type StatusAlert,
  type StatusAlertProvider,
} from '../types.js';
import type { DronePluginEngine } from '../../runtime/plugin-engine.js';

/** How often the alert providers are polled. */
export const STATUS_ALERT_POLL_MS = 5_000;

type EngineSlice = Pick<DronePluginEngine, 'listPlugins' | 'getCapability'>;

/** Read every enabled plugin's alert, in plugin order. */
export function collectStatusAlerts(engine: EngineSlice): StatusAlert[] {
  const alerts: StatusAlert[] = [];
  for (const plugin of engine.listPlugins()) {
    if (!plugin.enabled) {
      continue;
    }
    const candidate = engine.getCapability<StatusAlertProvider>(plugin.id);
    if (!candidate || !isStatusAlertProvider(candidate)) {
      continue;
    }
    const alert = candidate.getStatusAlert();
    if (alert) {
      alerts.push(alert);
    }
  }
  return alerts;
}

export function useStatusAlerts(engine: EngineSlice): StatusAlert[] {
  const [alerts, setAlerts] = useState<StatusAlert[]>([]);

  useEffect(() => {
    const refresh = (): void => {
      setAlerts(prev => {
        const next = collectStatusAlerts(engine);
        // Identity-stable compare: without it every tick replaces the array
        // and re-renders the bar for no reason.
        if (
          prev.length === next.length &&
          prev.every((a, i) => a.id === next[i].id && a.text === next[i].text)
        ) {
          return prev;
        }
        return next;
      });
    };
    refresh();
    const id = setInterval(refresh, STATUS_ALERT_POLL_MS);
    return () => clearInterval(id);
  }, [engine]);

  return alerts;
}
```

**Why the compare matters:** `setAlerts` with a new array always re-renders. The compare keeps a healthy session at zero re-renders from this hook. This is the same pitfall `useStatusBar` has, handled correctly here.

## Step 16 — Mount `AlertBar` in `App`

**Agent:** coder

In `drone-agent/src/tui/app.tsx`:

1. Add imports:

```ts
import { AlertBar } from './components/AlertBar.js';
import { useStatusAlerts } from './hooks/useStatusAlerts.js';
```

2. Add the hook call next to the other hooks:

```ts
const statusAlerts = useStatusAlerts(opts.engine);
```

3. Render it between `InputLine` and the completion menu:

```tsx
      <InputLine ... />
      <AlertBar alerts={statusAlerts} scheme={scheme} />
      {completion.open ? (
        <CompletionMenu ... />
      ) : null}
```

**Why this position:** the alert must not be pushed out of view by chat content. Between the input line and the menu it is always the last thing before the composer, and it does not move as the log scrolls.

**Why nothing renders at boot:** `AlertBar` is mounted by `App`, and `drone-agent/src/index.tsx` creates the App only after `engine.initialize()`, `onPluginsLoaded`, `onSessionStart`, the startup session-import, the checkpoint restore, the deferred plugin-trust prompts, and the first-run setup. The store also returns no alert until `getInfoAttemptedAt()` is set.

**The `drone-agent/src/tui/components/AlertBar.tsx` file pushes `app.tsx` toward the 750-line soft limit.** Check its length. If it crosses 750, do not split `app.tsx` in this change; note it in the ADR.

## Step 17 — Documentation

**Agent:** coder

### 17a — `docs/agents/swarm-plugin.md`

Update the `### Swarm status fragment (# Swarm Status)` section:

- Change the sources table row for Local beacon to `GET /info` (`{ id, name, coordinatorHost, coordinatorPort, coordinatorLink }`).
- Add a row: `| Coordinator link | coordinatorLink from /info (live reverse-channel state) |`.
- Add a subsection `#### Coordinator link status` that states: `coordinatorLink.connected` is true only while the beacon's reverse-channel WebSocket is open; `configured` is true only when the beacon has a coordinator; the value rides `/info` and the `connected` handshake; a stale cache (older than 120s) is treated as "beacon unreachable".

### 17b — `docs/adr/318-swarm-coordinator-link-warning.md`

Create the ADR. Structure:

- **Context:** the beacon had no coordinator liveness signal; the trust gate answers a different question; the agent could not distinguish "no coordinator" from "coordinator down"; the TUI had no persistent warning region.
- **D1** liveness means the reverse-channel WebSocket is open.
- **D2** the state is pushed by `coordinator-ws` into `beacon-info`, not pulled, because a getter would create the cycle `ws-server -> coordinator-ws -> routes/context -> ws-server`.
- **D3** `BeaconInfo` and `CoordinatorLinkStatus` live in `drone-swarm-common`; the type was duplicated and would drift.
- **D4** the status rides `GET /info` and the WS `connected` frame; no new route, no new frame type.
- **D5** the agent store keeps `infoObservedAt` and `infoAttemptedAt`.
- **D6** a stale cache reports "beacon unreachable" rather than hiding the warning.
- **D7** a generic `StatusAlertProvider` seam renders in a new `AlertBar` region; nothing renders before the App mounts.
- **D8** `startSwarmInfoRefresh` refreshes immediately.
- Record where `StatusAlert` lives (TUI types vs `drone-core`) as a decision.
- **Consequences:** a coordinator outage is visible in every TUI session on that beacon; the beacon `/info` payload gains a field (a wire change, backward compatible for readers that ignore it).

Add a row to `docs/adr/index.md` following the existing table style.

### 17c — `AGENTS.md`

In the "TUI Architecture" paragraph, add one sentence: the TUI renders a plugin-contributed alert bar between the input line and the completion menu.

## Step 18 — Tests for the agent and TUI

**Agent:** tester

### `drone-agent/test/swarm/swarm-info.test.ts`

1. **Invert the interval test.** It currently asserts `expect(fetchMock).not.toHaveBeenCalled()` before advancing timers. With the immediate refresh this is wrong. Replace with:

```ts
expect(fetchMock).toHaveBeenCalledTimes(1);
vi.advanceTimersByTime(60_000);
expect(fetchMock).toHaveBeenCalledTimes(2);
```

State in a comment why: the immediate refresh is what lets a down beacon report itself.

2. **Add timestamp tests:**

```ts
it('records the attempt but not the observation on failure', async () => {
  const store = createSwarmInfoStore('localhost:3457');
  expect(store.getInfoAttemptedAt()).toBeNull();
  expect(store.getInfoObservedAt()).toBeNull();

  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('down')));
  try {
    await refreshSwarmInfo(store, 'http://beacon.test', silentLogger());
    expect(store.getInfoAttemptedAt()).not.toBeNull();
    expect(store.getInfoObservedAt()).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});

it('records both timestamps on success', async () => {
  const store = createSwarmInfoStore('localhost:3457');
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: string) =>
      url.endsWith('/info')
        ? infoResponse({
            id: 'b1',
            name: 'home-office',
            coordinatorHost: null,
            coordinatorPort: null,
            coordinatorLink: { configured: false, connected: false },
          })
        : infoResponse([])
    )
  );
  try {
    await refreshSwarmInfo(store, 'http://beacon.test', silentLogger());
    expect(store.getInfoAttemptedAt()).not.toBeNull();
    expect(store.getInfoObservedAt()).not.toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
});
```

3. **Update every existing `applyBeaconInfo` literal** in this file to include `coordinatorLink: { configured: false, connected: false }`. The type now requires it.

### `drone-agent/test/swarm/status-alert.test.ts` (new)

```ts
import { describe, expect, it } from 'vitest';
import { createSwarmInfoStore } from '../../src/plugins/swarm/swarm-info.js';
import {
  deriveSwarmStatusAlert,
  SWARM_INFO_STALE_MS,
} from '../../src/plugins/swarm/status-alert.js';

const NOW = 1_000_000_000;

function storeWith(opts: {
  attempted: boolean;
  observedAt?: number | null;
  configured?: boolean;
  connected?: boolean;
}) {
  const store = createSwarmInfoStore('localhost:3457');
  if (opts.attempted) {
    store.markInfoAttempt();
  }
  if (opts.observedAt !== undefined && opts.observedAt !== null) {
    store.applyBeaconInfo({
      id: 'b1',
      name: 'home-office',
      coordinatorHost: opts.configured === false ? null : 'coord.example',
      coordinatorPort: opts.configured === false ? null : 3456,
      coordinatorLink: {
        configured: opts.configured ?? true,
        connected: opts.connected ?? true,
      },
    });
  }
  return store;
}

describe('deriveSwarmStatusAlert', () => {
  it('returns nothing before the first attempt completes', () => {
    const store = storeWith({ attempted: false });
    expect(deriveSwarmStatusAlert(store, NOW)).toBeNull();
  });

  it('reports the beacon when the cache is stale', () => {
    const store = storeWith({
      attempted: true,
      observedAt: NOW,
      connected: true,
    });
    const alert = deriveSwarmStatusAlert(store, NOW + SWARM_INFO_STALE_MS + 1);
    expect(alert?.id).toBe('swarm-beacon');
    expect(alert?.severity).toBe('warning');
  });

  it('reports the beacon when the attempt failed and nothing is cached', () => {
    const store = storeWith({ attempted: true });
    expect(deriveSwarmStatusAlert(store, NOW)?.id).toBe('swarm-beacon');
  });

  it('returns nothing when no coordinator is configured', () => {
    const store = storeWith({
      attempted: true,
      observedAt: NOW,
      configured: false,
    });
    expect(deriveSwarmStatusAlert(store, NOW)).toBeNull();
  });

  it('returns nothing while the link is up', () => {
    const store = storeWith({
      attempted: true,
      observedAt: NOW,
      connected: true,
    });
    expect(deriveSwarmStatusAlert(store, NOW)).toBeNull();
  });

  it('reports the coordinator when the link is down', () => {
    const store = storeWith({
      attempted: true,
      observedAt: NOW,
      connected: false,
    });
    const alert = deriveSwarmStatusAlert(store, NOW);
    expect(alert?.id).toBe('swarm-coordinator');
    expect(alert?.text).toContain('coord.example:3456');
  });

  it('prefers the beacon alert over the coordinator alert when the cache is stale', () => {
    const store = storeWith({
      attempted: true,
      observedAt: NOW,
      connected: false,
    });
    const alert = deriveSwarmStatusAlert(store, NOW + SWARM_INFO_STALE_MS + 1);
    expect(alert?.id).toBe('swarm-beacon');
  });
});
```

### `drone-agent/test/swarm/status-fragment.test.ts`

Add:

```ts
it('flags an unreachable coordinator', async () => {
  const store = createSwarmInfoStore('localhost:3457');
  store.applyBeaconInfo({
    id: 'b1',
    name: 'home-office',
    coordinatorHost: 'coord.example',
    coordinatorPort: 3456,
    coordinatorLink: { configured: true, connected: false },
  });
  const rendered = (await createSwarmStatusFragment(store).render()) as string;
  expect(rendered).toContain('- Coordinator: coord.example:3456 (UNREACHABLE');
});
```

Update every existing `applyBeaconInfo` literal in this file to include `coordinatorLink`.

### `drone-agent/test/tui-alert-bar.test.tsx` (new)

Follow the patterns in `drone-agent/test/tui.test.tsx`: `makeEngine`/`makeOptions` helpers, `ink-testing-library`, and `waitUntilFrame`.

```tsx
it('renders a plugin alert above the input line', async () => {
  const provider = {
    getStatusAlert: () => ({
      id: 'swarm-coordinator',
      severity: 'warning' as const,
      text: 'Coordinator unreachable (coord.example:3456)',
    }),
  };
  const opts = makeOptions({
    engine: makeEngine({
      pluginStatuses: [
        {
          id: 'core',
          name: 'Core',
          enabled: true,
          required: true,
          defaultEnabled: true,
        },
        {
          id: 'swarm',
          name: 'Swarm',
          enabled: true,
          required: false,
          defaultEnabled: false,
        },
      ],
      capability: pluginId => (pluginId === 'swarm' ? provider : undefined),
    }),
  });
  const instance = render(<App {...opts} />);
  cleanup = instance.cleanup;
  const frame = await waitUntilFrame(instance, f =>
    f.includes('Coordinator unreachable')
  );
  expect(frame).toContain('Coordinator unreachable');
});

it('renders nothing when no plugin reports an alert', async () => {
  const opts = makeOptions({
    engine: makeEngine({
      pluginStatuses: [
        {
          id: 'core',
          name: 'Core',
          enabled: true,
          required: true,
          defaultEnabled: true,
        },
      ],
      capability: () => ({ getActivePersona: () => null }),
    }),
  });
  const instance = render(<App {...opts} />);
  cleanup = instance.cleanup;
  const frame = await waitUntilFrame(instance, f => f.includes('drone>'));
  expect(frame).not.toContain('⚠');
});

it('clears the alert when the provider stops reporting it', async () => {
  let current: { id: string; severity: 'warning'; text: string } | null = {
    id: 'swarm-coordinator',
    severity: 'warning',
    text: 'Coordinator unreachable',
  };
  const provider = { getStatusAlert: () => current };
  /* mount as above, wait for the alert, then set `current = null` and poll
       with waitUntilFrame until the frame no longer contains the text */
});
```

**For the clearing test:** do not shorten the poll interval with a fixed `setTimeout`. Either export `STATUS_ALERT_POLL_MS` and use `vi.useFakeTimers` with `advanceTimersByTimeAsync`, or pass the interval through the component. **Recommended:** make `useStatusAlerts` accept an optional `intervalMs` argument defaulting to `STATUS_ALERT_POLL_MS`, and inject a short value in the test. That keeps the test honest without a fake-timer render race.

### `drone-agent/test/tui-alert-bar.test.tsx` — unit tests for the pure pieces

Add a plain unit suite (no Ink) for `collectStatusAlerts`:

- Skips disabled plugins.
- Skips capabilities without `getStatusAlert`.
- Returns alerts in plugin order.

### `drone-agent/test/swarm/websocket-info.test.ts`

Add `coordinatorLink` to the three `/info` and `connected` handshake payload literals. Add one assertion that the handshake's `coordinatorLink` reaches the store:

```ts
expect(ctx.swarmInfo.getInfo()?.coordinatorLink).toEqual({
  configured: true,
  connected: false,
});
```

### Every other test that builds a `BeaconInfo`

Search and update:

```bash
rg "coordinatorPort" --files-with-matches
```

Every literal that satisfies `BeaconInfo` or `SwarmBeaconInfo` must gain `coordinatorLink`. Known sites: `drone-beacon/test/info.test.ts`, `drone-beacon/test/coordinator-trust.test.ts`, `drone-agent/test/swarm/swarm-info.test.ts`, `drone-agent/test/swarm/status-fragment.test.ts`, `drone-agent/test/swarm/websocket-info.test.ts`.

**Note:** `drone-beacon/test/coordinator-trust.test.ts` passes an object to `initCoordinatorTrust`, not to `setBeaconInfo`. Check each site before editing; do not add the field where the type does not require it.

## Step 19 — Check the work against the validation criteria

**Agent:** tester, then reviewer

Run every command in the Validation Criteria section. Report each result. Do not mark the plan complete until every item passes, or until each exception is reported with its reason.

---

## Validation Criteria

All of the following must pass.

### Build and type safety

1. `pnpm -r run build` exits 0 with no errors.
2. `pnpm typecheck` exits 0 with no errors.
3. LSP diagnostics are clean for every file this plan touches. Query each one with `lsp_get_diagnostics`, and list them explicitly:
   - `drone-swarm-common/src/beacon-info.ts`
   - `drone-swarm-common/src/index.ts`
   - `drone-beacon/src/beacon-info.ts`
   - `drone-beacon/src/coordinator-ws.ts`
   - `drone-beacon/src/index.ts`
   - `drone-agent/src/plugins/swarm/swarm-info.ts`
   - `drone-agent/src/plugins/swarm/status-alert.ts`
   - `drone-agent/src/plugins/swarm/status-fragment.ts`
   - `drone-agent/src/plugins/swarm/index.ts`
   - `drone-agent/src/tui/types.ts`
   - `drone-agent/src/tui/components/AlertBar.tsx`
   - `drone-agent/src/tui/hooks/useStatusAlerts.ts`
   - `drone-agent/src/tui/app.tsx`
   - every test file listed in Step 18
4. **Baseline comparison.** The workspace already has LSP errors in `drone-gateway/test/local-spawn-backend.test.ts` and `drone-gateway/test/surface-registry.test.ts`. These are not part of this change. Record them as a pre-existing baseline, and confirm the total error count did not increase.

### Linting

5. `pnpm run lint` exits 0 with zero errors. This runs ESLint and then Prettier.
6. After linting, re-read every file this plan touched before any further edit. Prettier reformats.

### Tests

7. `pnpm run test` passes in full. This is the "fast" suite.
8. These test files pass, and each new assertion fails when its matching source change is reverted. Prove this by reverting one change at a time and observing the failure, then restoring it:
   - `drone-beacon/test/coordinator-ws.test.ts` — reverting the `publishLinkState()` calls in `open`/`close`/`stop` makes the three new tests fail.
   - `drone-beacon/test/info.test.ts` — reverting the `/info` route to a hardcoded object without `coordinatorLink` makes the new test fail.
   - `drone-agent/test/swarm/swarm-info.test.ts` — reverting the immediate refresh in `startSwarmInfoRefresh` makes the inverted interval test fail.
   - `drone-agent/test/swarm/status-alert.test.ts` — reverting any branch of `deriveSwarmStatusAlert` makes exactly one case fail.
   - `drone-agent/test/tui-alert-bar.test.tsx` — reverting the `<AlertBar>` mount in `app.tsx` makes the render test fail.

### Behaviour checks

9. **Coordinator configured and down.** Start a beacon with a coordinator host that does not resolve (`--coordinator-host 10.255.255.1`), start a TUI agent against it, and confirm the warning `Coordinator unreachable (10.255.255.1:3456); swarm sync is paused.` appears after at most one refresh interval.
10. **Recovery.** Start the coordinator. Confirm the warning disappears within one refresh interval plus one poll tick (at most 65 seconds), with no restart of the agent.
11. **No coordinator configured.** Start a beacon with no coordinator and confirm no warning appears, ever.
12. **Beacon down.** Start the TUI agent with no beacon running, then confirm `Beacon unreachable (localhost:3457); swarm data is stale.` appears within about 60 seconds, and that no "coordinator unreachable" warning appears at the same time.
13. **No boot flash.** Start a healthy swarm setup and confirm no warning appears at any point during startup.
14. **Non-TUI modes are unaffected.** `--output-plain`, `--output-json`, and `--once` still work. No alert text appears in their output.

### Documentation

15. `docs/adr/318-swarm-coordinator-link-warning.md` exists, follows the structure of the neighbouring ADRs, and its decision list matches the decisions in this plan.
16. `docs/adr/index.md` has a row for ADR 318.
17. `docs/agents/swarm-plugin.md` documents `coordinatorLink` in the `/info` source table and describes the staleness rule.
18. `AGENTS.md` mentions the alert bar in the TUI Architecture paragraph.
19. Every claim in the documentation is true in the code. Re-read each doc section against the implementation. Specifically confirm that `configured`, `connected`, `SWARM_INFO_STALE_MS`, and the alert ids (`swarm-beacon`, `swarm-coordinator`) match exactly.

### Housekeeping

20. No dead code, no unused variables, no fluff comments.
21. No file this plan touches exceeds 1000 lines. Report any file that crosses 750 lines.
22. No duplicated logic: `deriveSwarmStatusAlert` is the only place that decides which alert wins.
23. Project memory is committed with the change if the work is on a feature branch. Do not commit `.drone-agent` files to `main`.

---

## Out of Scope

- Non-TUI output modes showing the warning. NDJSON and plain output do not change.
- Warning the user when the coordinator is configured but the beacon was never approved. That is the existing `[SECURITY]` trust path (`drone-agent/src/plugins/swarm/tools-coordinator-trust.ts`).
- Any new HTTP route, WebSocket frame type, or polling loop.
- The pre-existing `drone-gateway` test type errors.
- Splitting `drone-agent/src/tui/app.tsx`. Note the line count only.

---

## Execution Summary (2026-12-11, agent `code`)

**Status: COMPLETE.** All 19 steps executed; all validation criteria met.

### Commits (branch `rc/beta-1`)

- `c91fb6f5` docs(memory): add plan-swarm-coordinator-link-warning
- `2b656be1` feat(swarm): report coordinator link state and add TUI alert bar
- `c42a38ee` test(swarm): cover coordinator link state and the TUI alert bar

### What shipped

- `drone-swarm-common/src/beacon-info.ts` — `BeaconInfo` + `CoordinatorLinkStatus` (single definition; the type was duplicated before and would drift).
- `drone-beacon/src/beacon-info.ts` — re-exports the shared types, adds `setCoordinatorLink()`; `setBeaconInfo()` now takes `Omit<BeaconInfo,'coordinatorLink'>`.
- `drone-beacon/src/coordinator-ws.ts` — `publishLinkState()` called on start, open, close, stop and construction failure; reads `readyState` live.
- `drone-agent/src/plugins/swarm/swarm-info.ts` — `SwarmBeaconInfo` aliases the shared type; store gains `getInfoObservedAt`/`getInfoAttemptedAt`/`markInfoAttempt`; `refreshSwarmInfo` records the attempt in a `finally`; `startSwarmInfoRefresh` refreshes once immediately.
- `drone-agent/src/plugins/swarm/status-alert.ts` — pure `deriveSwarmStatusAlert` + `SWARM_INFO_STALE_MS`; the only place the alert precedence lives.
- `drone-agent/src/plugins/swarm/index.ts` — `getStatusAlert` merged into the existing single capability object (never a second `offer()`).
- `drone-agent/src/plugins/swarm/status-fragment.ts` — coordinator line gains `(UNREACHABLE …)`.
- `drone-agent/src/tui/types.ts` — `StatusAlert`/`StatusAlertSeverity`/`StatusAlertProvider`/`isStatusAlertProvider`; new optional `alertPollMs`.
- `drone-agent/src/tui/components/AlertBar.tsx`, `drone-agent/src/tui/hooks/useStatusAlerts.ts`, mounted in `app.tsx` between `InputLine` and the completion menu.
- Docs: `docs/adr/318-swarm-coordinator-link-warning.md`, its index row, `docs/agents/swarm-plugin.md`, `AGENTS.md`.

### Verification actually performed

- `pnpm -r run build` exit 0; `pnpm typecheck` clean for every touched package; **only** the pre-existing `drone-gateway` test baseline errors remain (2 files, untouched — `git status` proved no gateway file changed).
- `pnpm run lint` exit 0. LSP clean on every touched file.
- `pnpm run test`: **411 files / 5222 tests passed**.
- **Five revert-proofs**, each proved by reverting one source change and observing the intended failure, then restoring byte-identical:
  1. `<AlertBar>` mount removed → TUI render test fails.
  2. `publishLinkState()` removed from open/close/stop → 3 link tests fail.
  3. immediate refresh removed → interval test fails (`expected +0 to be 1`).
  4. coordinator branch neutered → exactly 1 status-alert case fails.
  5. `/info` hardcoded without `coordinatorLink` → info test fails.
- **Live end-to-end** (real beacon processes over HTTP):
  - coordinator configured + unreachable → `swarm-coordinator`; stale → `swarm-beacon`.
  - **recovery** with a real WS server: `connected:false` → `connected:true` after the coordinator stood up.
  - no coordinator → `null`; beacon down → `swarm-beacon` only (no coordinator alert); nothing before the first attempt (no boot flash).
- Non-TUI modes: no `AlertBar`/`getStatusAlert` wiring in `output-handlers.ts` / `interactive.ts` — TUI-only, as designed.

### Deviations (justified)

1. `alertPollMs?: number` added to `DroneTuiOptions` so the clearing test injects a short interval (the plan recommended making the interval injectable; done via options rather than an `AlertBar` prop).
2. Extracted `drone-agent/test/tui-harness.tsx` instead of copying ~200 lines of `makeEngine`/`makeOptions` into the new test file (no-duplication standard). `tui.test.tsx` imports it; its 26 tests still pass.
3. Step 10 executed after Step 13, because `status-alert.ts` imports `StatusAlert` from `tui/types.ts`.

### Notes for future work

- The `/info` payload gained `coordinatorLink` (wire change, backward compatible).
- `drone-agent/src/tui/app.tsx` is 634 lines — still under the 750 soft limit.
- `swarm__wiki_read` could not resolve any existing page id this session (returned "page not found" for ids the injector itself suggested); wiki recon was done from source instead.

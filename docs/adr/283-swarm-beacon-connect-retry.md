---
tags: [decision, adr, swarm, beacon, agent, plugin, retry, resilience]
related:
  [
    231-agent-termination-ladder-and-reconcile.md,
    282-stale-agent-reaping-and-abnormal-exit.md,
  ]
---

# 283 — Swarm beacon connect retry

**Summary**: The swarm plugin gave up on the beacon after one failed
`POST /agents`: it logged "Swarm features will be disabled." and returned early,
skipping every registration (fragments, capability, providers, hooks, slash
commands, tools, heartbeat, shutdown hook). A non-2xx response was wrongly
treated as success. This ADR registers the full swarm surface unconditionally,
gates only the network calls on connectivity, and retries the beacon connection
with exponential backoff until it succeeds. It also reloads the persona/skill
providers on WebSocket reconnect.

**Status**: Accepted (2026-11-29, branch `feat/swarm-beacon-connect-retry`)

## Context

`register()` in `drone-agent/src/plugins/swarm/index.ts` sent one
`POST ${baseUrl}/agents`. If the fetch threw — a beacon that was not yet up, a
network blip, a restart — it logged an error and `return`ed. That early return
skipped the prompt fragments, the capability offer, the persona and skill
providers, the hooks, the slash commands, the tools, the heartbeat, and the
shutdown hook. The plugin stayed dead for the whole process lifetime; a beacon
that came back seconds later was never picked up.

A non-2xx response fell through to the `"Registered with beacon"` log, so a
beacon that actively rejected the agent looked like a success.

The WebSocket has its own infinite reconnect (`websocket.ts` `onclose`), but its
`onopen` handler only refreshed the swarm-info cache. After a beacon restart the
persona/skill providers stayed stale until the next full reload.

## Decision

- **D1 — Always register the full surface.** `register()` registers every
  fragment, the capability, the providers, the hooks, the slash commands, the
  tools, the heartbeat, and the shutdown hook, unconditionally. No early return.
- **D2 — Gate only network calls.** Connectivity gates the network calls only.
  Swarm content stays empty while the beacon is down: the fragments self-hide,
  the tools stay unmounted, and the providers return empty maps. No late
  `activate()` step.
- **D3 — Capability always offered.** The `swarm` capability is offered at load
  time. It exposes `getBeaconUrl`, `getAgentId`, `registerWsHandler`, and
  `runImport` — all harmless offline. Consumers (`extensions`, `search`,
  `herdr`) get a stable handle immediately.
- **D4 — One connection entry point.** `connectToBeacon(ctx)` in the new
  `connect.ts` runs `POST /agents` → `reloadFromBeacon` →
  `registerSwarmSession` → `refreshSwarmInfo` → `connectWebSocket`. Both a
  transport error and a non-2xx response mean "not connected".
- **D5 — Retry with capped backoff.** `connectWithRetry` runs one attempt and,
  on failure, schedules `scheduleConnectRetry`. The delay is
  `min(1000 * 2^attempt, 15 * 60 * 1000)`; it retries forever and resets the
  attempt counter on the first success. `onPluginsLoaded` calls it once.
- **D6 — Reload providers on WS reconnect.** The WebSocket `onopen` handler
  calls `reloadFromBeacon` after `refreshSwarmInfo`, so a beacon restart does
  not leave stale providers.
- **D7 — No new config keys.** The retry parameters are module constants
  (`CONNECT_RETRY_BASE_MS`, `CONNECT_RETRY_MAX_MS`).
- **D8 — Shutdown and recycle cleanup.** `cancelConnectRetry` clears the timer
  on `onShutdown` and on session recycle. `scheduleConnectRetry` does nothing
  while `ctx.shuttingDown` or when a retry is already pending. The timer is not
  unref'd; it is cleared on shutdown.
- **D9 — Logging only.** The first failure logs at `warn`. Later failures log
  at `info`. Success logs at `info` once. No TUI notice.
- **D10 — One `interactive` source of truth.** `interactive` moves onto
  `SwarmContext` (`ctx.interactive`, set once in `register()` from
  `runtimeInfo.swarmSpawned`). `registerHooks` drops its `interactive`
  parameter and reads `ctx.interactive`.
- **D11 — No import cycle.** `buildSessionSnapshot` and `registerSwarmSession`
  move from `hooks.ts` to `connect.ts` so `connect.ts` does not import
  `hooks.ts`.

## Consequences

- A beacon that is down at agent start is picked up on the first successful
  retry, with no restart and no operator action. Swarm functionality turns on by
  itself.
- A beacon that is down forever costs one `POST /agents` per capped interval,
  never more than once every 15 minutes.
- The agent surface is stable whether or not the beacon is reachable, so
  consumers that request the `swarm` capability never see it appear or
  disappear.
- Providers no longer go stale after a beacon restart.
- The `swarm` capability being always present means a consumer must not assume
  a live beacon from the mere presence of the capability; it must tolerate the
  empty-provider / unmounted-tool state.

## Does not amend an earlier ADR

This decision follows ADR 282 (stale-agent reaping and abnormal-exit
announcement), which hardened the beacon's view of a dead agent. This ADR
hardens the agent's view of a dead beacon — the two are complementary halves of
the same connect/disconnect resilience story.

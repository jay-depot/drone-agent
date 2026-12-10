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
    const regRes = await ctx.fetch(`${baseUrl}/agents`, {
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
      await surfacePendingCoordinatorTrust(baseUrl, registration, ctx.fetch);
    }
    return true;
  } catch (err) {
    registration.logger.info(`Beacon registration attempt failed: ${err}`);
    return false;
  }
}

/**
 * Build the names-only session snapshot the coordinator pushes to every node
 * on `sessionStarted`.
 */
export function buildSessionSnapshot(
  ctx: SwarmContext,
  interactive: boolean
): DroneSessionSnapshot {
  const { registration } = ctx;
  const runtime = registration.request<{
    isSubagent?: boolean;
    extensionHint?: string;
  }>('runtime');
  return {
    protocolVersion: EXTENSION_PROTOCOL_VERSION,
    sessionId: ctx.sessionId,
    personaId: null,
    beaconId: ctx.sessionId,
    interactive,
    isSubagent: runtime?.isSubagent === true,
    cwd: process.cwd(),
    enabledPlugins: registration
      .listPlugins()
      .filter(p => p.enabled)
      .map(p => p.id),
    mountedTools: registration.listMountedTools().map(t => t.name),
    extensionHint: runtime?.extensionHint,
  };
}

/**
 * Register the swarm session with the beacon, forwarding a names-only session
 * snapshot the coordinator pushes to every node on `sessionStarted`.
 */
export async function registerSwarmSession(
  ctx: SwarmContext,
  interactive = false
): Promise<void> {
  try {
    const res = await ctx.fetch(`${ctx.baseUrl}/sync/sessions/register`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: ctx.sessionId,
        personaId: null,
        beaconId: ctx.sessionId,
        interactive,
        snapshot: buildSessionSnapshot(ctx, interactive),
      }),
    });
    if (!res.ok) {
      ctx.registration.logger.warn(
        `Failed to register swarm session: ${res.status}`
      );
    } else {
      ctx.registration.logger.info(`Registered swarm session ${ctx.sessionId}`);
    }
  } catch (err) {
    ctx.registration.logger.warn(`Failed to register swarm session: ${err}`);
  }
}

/**
 * Run one full connection attempt. On success the WebSocket owns reconnect
 * from here. On failure the caller decides whether to retry.
 */
export async function connectToBeacon(ctx: SwarmContext): Promise<boolean> {
  if (!(await registerAgentWithBeacon(ctx))) {
    return false;
  }
  await reloadFromBeacon(ctx);
  await ctx.macrosCap?.reloadMacros();
  await registerSwarmSession(ctx, ctx.interactive);
  void refreshSwarmInfo(
    ctx.swarmInfo,
    ctx.baseUrl,
    ctx.registration.logger,
    ctx.fetch
  );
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

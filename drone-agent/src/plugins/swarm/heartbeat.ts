/**
 * Heartbeat and shutdown for the swarm plugin.
 */

import type { SwarmContext } from './context.js';
import { flushEventBuffer } from './hooks.js';
import { cancelConnectRetry } from './connect.js';
import { BeaconConfigInjector } from './config.js';
import type { DroneConfigCapability, DronePersonaCapability } from 'drone-core';

/**
 * Send a heartbeat to the beacon.
 */
async function heartbeat(ctx: SwarmContext): Promise<void> {
  try {
    const personaId =
      ctx.registration
        .request<DronePersonaCapability>('persona')
        ?.getActivePersona()?.id ?? null;
    await ctx.fetch(`${ctx.baseUrl}/agents/${ctx.sessionId}/heartbeat`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ personaId }),
    });
  } catch {
    // Silently ignore heartbeat failures
  }
}

/**
 * Start the heartbeat interval.
 */
export function startHeartbeat(ctx: SwarmContext): NodeJS.Timeout {
  return setInterval(() => heartbeat(ctx), 30000);
}

/**
 * Register the shutdown hook.
 */
export function registerShutdown(
  ctx: SwarmContext,
  heartbeatInterval: NodeJS.Timeout,
  swarmInfoInterval: NodeJS.Timeout,
  beaconConfigInjector: BeaconConfigInjector | null,
  configCap: DroneConfigCapability | undefined
): void {
  // Priority 0: inform the beacon before any other onShutdown hook runs, so
  // the beacon sees the agent go offline even if a later hook blocks.
  ctx.registration.hooks.onShutdown(
    async () => {
      ctx.shuttingDown = true;
      clearInterval(heartbeatInterval);
      clearInterval(swarmInfoInterval);
      cancelConnectRetry(ctx);
      if (ctx.ws) ctx.ws.close();
      await flushEventBuffer(ctx);
      if (beaconConfigInjector && configCap) {
        configCap.unregisterInjector(beaconConfigInjector.id);
      }
      // End swarm session on coordinator
      try {
        await ctx.fetch(`${ctx.baseUrl}/sync/sessions/${ctx.sessionId}`, {
          method: 'DELETE',
        });
      } catch {
        // Silently ignore cleanup failures
      }
      try {
        await ctx.fetch(`${ctx.baseUrl}/agents/${ctx.sessionId}`, {
          method: 'DELETE',
        });
      } catch {
        // Silently ignore cleanup failures
      }
    },
    { priority: 0 }
  );
}

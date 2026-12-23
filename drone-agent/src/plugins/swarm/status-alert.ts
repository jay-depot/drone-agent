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

/**
 * How long a session-key displacement stays on the alert bar. A displacement
 * is an event, not a steady state, so the alert clears on its own rather than
 * persisting for the life of the beacon process (ADR 333 D9).
 */
export const SESSION_KEY_DISPLACED_ALERT_MS = 5 * 60_000;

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

  // A recent session-key displacement is a security event and outranks the
  // link-health warnings (ADR 333).
  const displacedAt = store.getInfo()?.sessionKeyDisplacedAt ?? null;
  if (
    displacedAt !== null &&
    now - displacedAt <= SESSION_KEY_DISPLACED_ALERT_MS
  ) {
    return {
      id: 'swarm-session-key-displaced',
      severity: 'error',
      text: 'Session key was displaced by another connection — your identity may be in use elsewhere.',
    };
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

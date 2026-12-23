import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSwarmInfoStore } from '../../src/plugins/swarm/swarm-info.js';
import {
  deriveSwarmStatusAlert,
  SWARM_INFO_STALE_MS,
  SESSION_KEY_DISPLACED_ALERT_MS,
} from '../../src/plugins/swarm/status-alert.js';

const NOW = 1_000_000_000;

/**
 * The store stamps its own timestamps with `Date.now()`, so pin the clock
 * rather than hand-feeding a synthetic `now` that the store never saw.
 */
function storeWith(opts: {
  attempted: boolean;
  observed?: boolean;
  configured?: boolean;
  connected?: boolean;
  displacedAt?: number | null;
}) {
  const store = createSwarmInfoStore('localhost:3457');
  if (opts.attempted) {
    store.markInfoAttempt();
  }
  if (opts.observed) {
    store.applyBeaconInfo({
      id: 'b1',
      name: 'home-office',
      coordinatorHost: opts.configured === false ? null : 'coord.example',
      coordinatorPort: opts.configured === false ? null : 3456,
      coordinatorLink: {
        configured: opts.configured ?? true,
        connected: opts.connected ?? true,
      },
      sessionKeyDisplacedAt: opts.displacedAt ?? null,
    });
  }
  return store;
}

describe('deriveSwarmStatusAlert', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('returns nothing before the first attempt completes', () => {
    expect(
      deriveSwarmStatusAlert(storeWith({ attempted: false }), NOW)
    ).toBeNull();
  });

  it('reports the beacon when the cache is stale', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      connected: true,
    });
    const alert = deriveSwarmStatusAlert(store, NOW + SWARM_INFO_STALE_MS + 1);
    expect(alert?.id).toBe('swarm-beacon');
    expect(alert?.severity).toBe('warning');
  });

  it('reports the beacon when the attempt failed and nothing is cached', () => {
    expect(
      deriveSwarmStatusAlert(storeWith({ attempted: true }), NOW)?.id
    ).toBe('swarm-beacon');
  });

  it('returns nothing when no coordinator is configured', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      configured: false,
    });
    expect(deriveSwarmStatusAlert(store, NOW)).toBeNull();
  });

  it('returns nothing while the link is up', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      connected: true,
    });
    expect(deriveSwarmStatusAlert(store, NOW)).toBeNull();
  });

  it('reports the coordinator when the link is down', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      connected: false,
    });
    const alert = deriveSwarmStatusAlert(store, NOW);
    expect(alert?.id).toBe('swarm-coordinator');
    expect(alert?.text).toContain('coord.example:3456');
  });

  it('prefers the beacon alert over the coordinator alert when the cache is stale', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      connected: false,
    });
    const alert = deriveSwarmStatusAlert(store, NOW + SWARM_INFO_STALE_MS + 1);
    expect(alert?.id).toBe('swarm-beacon');
  });

  it('reports a recent session-key displacement with error severity', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      connected: true,
      displacedAt: NOW - 1000,
    });
    const alert = deriveSwarmStatusAlert(store, NOW);
    expect(alert?.id).toBe('swarm-session-key-displaced');
    expect(alert?.severity).toBe('error');
  });

  it('outranks the coordinator-link warning while recent', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      connected: false,
      displacedAt: NOW - 1000,
    });
    expect(deriveSwarmStatusAlert(store, NOW)?.id).toBe(
      'swarm-session-key-displaced'
    );
  });

  it('clears the displacement alert after the window', () => {
    const store = storeWith({
      attempted: true,
      observed: true,
      connected: true,
      displacedAt: NOW - SESSION_KEY_DISPLACED_ALERT_MS - 1,
    });
    expect(deriveSwarmStatusAlert(store, NOW)).toBeNull();
  });
});

import { describe, expect, it, vi } from 'vitest';
import {
  createSwarmInfoStore,
  refreshSwarmInfo,
  startSwarmInfoRefresh,
} from '../../src/plugins/swarm/swarm-info.js';
import { silentLogger } from '../helpers.js';

function infoResponse(body: unknown, ok = true): Response {
  return { ok, json: async () => body } as Response;
}

const NO_COORDINATOR_LINK = { configured: false, connected: false };

describe('swarm info store', () => {
  it('applies beacon info and roster snapshots', () => {
    const store = createSwarmInfoStore('localhost:3457');
    expect(store.getInfo()).toBeNull();
    expect(store.getRoster()).toEqual([]);
    expect(store.getLocalAddress()).toBe('localhost:3457');

    store.applyBeaconInfo({
      id: 'b1',
      name: 'home-office',
      coordinatorHost: 'coord',
      coordinatorPort: 3456,
      coordinatorLink: NO_COORDINATOR_LINK,
    });
    store.replaceRoster([
      {
        id: 'b1',
        name: 'home-office',
        host: 'localhost',
        port: 3457,
        connected: true,
        trustStatus: 'approved',
      },
    ]);
    expect(store.getInfo()?.name).toBe('home-office');
    expect(store.getRoster()).toHaveLength(1);
  });

  it('starts with no observation and no attempt timestamps', () => {
    const store = createSwarmInfoStore('localhost:3457');
    expect(store.getInfoObservedAt()).toBeNull();
    expect(store.getInfoAttemptedAt()).toBeNull();
  });
});

describe('refreshSwarmInfo', () => {
  it('applies info and roster on success', async () => {
    const store = createSwarmInfoStore('localhost:3457');
    const fetchMock = vi.fn(async (url: string) => {
      if (url.endsWith('/info')) {
        return infoResponse({
          id: 'b1',
          name: 'home-office',
          coordinatorHost: 'coord',
          coordinatorPort: 3456,
          coordinatorLink: NO_COORDINATOR_LINK,
        });
      }
      return infoResponse([
        {
          id: 'b1',
          name: 'home-office',
          host: 'localhost',
          port: 3457,
          connected: true,
          trustStatus: 'approved',
        },
        { id: 'b2', name: 'workshop', host: '10.0.0.2', port: 3457 },
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await refreshSwarmInfo(store, 'http://beacon.test', silentLogger());
      expect(store.getInfo()?.name).toBe('home-office');
      expect(store.getRoster()).toHaveLength(2);
      expect(store.getRoster()[1]).toMatchObject({
        id: 'b2',
        connected: false,
        trustStatus: null,
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('keeps the last known values on transport failure', async () => {
    const store = createSwarmInfoStore('localhost:3457');
    store.applyBeaconInfo({
      id: 'b1',
      name: 'home-office',
      coordinatorHost: null,
      coordinatorPort: null,
      coordinatorLink: NO_COORDINATOR_LINK,
    });
    store.replaceRoster([
      {
        id: 'b1',
        name: 'home-office',
        host: 'localhost',
        port: 3457,
        connected: true,
        trustStatus: 'approved',
      },
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockRejectedValue(new Error('network down'))
    );
    try {
      await refreshSwarmInfo(store, 'http://beacon.test', silentLogger());
      expect(store.getInfo()?.name).toBe('home-office');
      expect(store.getRoster()).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('never regresses the roster to empty on a non-array response', async () => {
    const store = createSwarmInfoStore('localhost:3457');
    store.replaceRoster([
      {
        id: 'b1',
        name: 'home-office',
        host: 'localhost',
        port: 3457,
        connected: true,
        trustStatus: 'approved',
      },
    ]);

    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        url.endsWith('/info')
          ? infoResponse({ id: 'b1', name: 'home-office' })
          : infoResponse({ error: 'coordinator unavailable' })
      )
    );
    try {
      await refreshSwarmInfo(store, 'http://beacon.test', silentLogger());
      expect(store.getRoster()).toHaveLength(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  // The two timestamp tests below are what let the TUI tell "still starting
  // up" (no attempt yet) from "asked and the beacon did not answer".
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
              coordinatorLink: NO_COORDINATOR_LINK,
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
});

describe('startSwarmInfoRefresh', () => {
  // The immediate refresh is what lets a beacon that is down from the first
  // second report itself: `connectToBeacon` returns early when registration
  // fails, so without it the store stays empty for a whole interval and the
  // "beacon unreachable" alert could never fire.
  it('refreshes immediately, then on the interval, and clears cleanly', async () => {
    vi.useFakeTimers();
    const store = createSwarmInfoStore('localhost:3457');
    const fetchMock = vi.fn(async (_url: string) => infoResponse([]));
    vi.stubGlobal('fetch', fetchMock);
    const infoCalls = (): number =>
      fetchMock.mock.calls.filter(([url]) => String(url).endsWith('/info'))
        .length;
    try {
      const interval = startSwarmInfoRefresh(
        store,
        'http://beacon.test',
        silentLogger()
      );
      expect(infoCalls()).toBe(1);
      vi.advanceTimersByTime(60_000);
      expect(infoCalls()).toBe(2);
      clearInterval(interval);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
    }
  });
});

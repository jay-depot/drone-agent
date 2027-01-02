import { describe, expect, it, vi } from 'vitest';
import { main } from '../src/index.js';
import { ApiError, SwarmClient } from '../src/client.js';

interface RecordedCall {
  method: string;
  url: string;
}

const BEACON_READ_THROUGH_MESSAGE =
  'The beacon is a read-through. Use --coordinator for session log, get, process, processed, archive, and restore.';

const SESSION_ID = 'SID';

/**
 * Records every request the client makes and answers with a canned JSON body.
 * The body callback receives the request URL so a test can vary the shape.
 */
function makeRecordingFetch(
  calls: RecordedCall[],
  body: (url: string) => unknown = () => ({})
): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    calls.push({ method: init?.method ?? 'GET', url });
    const text = JSON.stringify(body(url));
    return Promise.resolve({
      status: 200,
      text: async () => text,
    } as unknown as Response);
  }) as typeof fetch;
}

/** Replaces the concrete session id in a path with the `:id` placeholder. */
function normalizePath(pathname: string): string {
  return pathname.split(`/${SESSION_ID}`).join('/:id');
}

describe('SwarmClient --beacon dialect', () => {
  it('calls exactly the routes the beacon serves', async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl = makeRecordingFetch(calls, url =>
      url.endsWith('/transcript')
        ? { session: { id: SESSION_ID }, transcript: '--- Turn 1 ---' }
        : { sessions: [], count: 0 }
    );
    const client = new SwarmClient(
      'beacon',
      'http://beacon.test',
      undefined,
      fetchImpl
    );

    await client.listSessions();
    await client.getSessionTranscript(SESSION_ID);

    const routeSet = new Set(
      calls.map(c => `${c.method} ${normalizePath(new URL(c.url).pathname)}`)
    );
    expect(routeSet).toEqual(
      new Set(['GET /sessions', 'GET /sessions/:id/transcript'])
    );
  });

  it('builds /sessions for listSessions (never /sync/sessions)', async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl = makeRecordingFetch(calls, () => ({
      sessions: [],
      count: 0,
    }));
    const client = new SwarmClient(
      'beacon',
      'http://beacon.test',
      undefined,
      fetchImpl
    );

    await client.listSessions();

    expect(calls).toHaveLength(1);
    expect(new URL(calls[0].url).pathname).toBe('/sessions');
    expect(calls.every(c => !c.url.includes('/sync'))).toBe(true);
  });

  it('builds /sessions for listSessions with query params, without the /sync prefix', async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl = makeRecordingFetch(calls, () => ({
      sessions: [],
      count: 0,
    }));
    const client = new SwarmClient(
      'beacon',
      'http://beacon.test',
      undefined,
      fetchImpl
    );

    await client.listSessions({ status: 'ended' });

    expect(new URL(calls[0].url).pathname).toBe('/sessions');
    expect(new URL(calls[0].url).search).toBe('?status=ended');
  });

  const beaconOnlyVerbs: Array<{
    name: string;
    invoke: (client: SwarmClient) => Promise<unknown>;
  }> = [
    { name: 'log', invoke: c => c.getSessionLog(SESSION_ID) },
    { name: 'get', invoke: c => c.getSession(SESSION_ID) },
    { name: 'process', invoke: c => c.processSession(SESSION_ID) },
    { name: 'processed', invoke: c => c.markSessionProcessed(SESSION_ID) },
    { name: 'archive', invoke: c => c.archiveSession(SESSION_ID) },
    { name: 'restore', invoke: c => c.restoreSession(SESSION_ID) },
  ];

  it.each(beaconOnlyVerbs)(
    'refuses the $name verb on the beacon target and issues no HTTP call',
    async ({ invoke }) => {
      const calls: RecordedCall[] = [];
      const fetchImpl = makeRecordingFetch(calls);
      const client = new SwarmClient(
        'beacon',
        'http://beacon.test',
        undefined,
        fetchImpl
      );

      await expect(invoke(client)).rejects.toThrow(BEACON_READ_THROUGH_MESSAGE);
      expect(calls).toHaveLength(0);
    }
  );

  it('throws an ApiError so the CLI maps it to a non-zero exit', async () => {
    const client = new SwarmClient('beacon', 'http://beacon.test', undefined);
    await expect(client.getSession(SESSION_ID)).rejects.toBeInstanceOf(
      ApiError
    );
  });
});

describe('SwarmClient --coordinator dialect', () => {
  it('builds the coordinator session routes for every verb', async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl = makeRecordingFetch(calls, () => ({ session: {} }));
    const client = new SwarmClient(
      'coordinator',
      'http://coordinator.test',
      undefined,
      fetchImpl
    );

    await client.listSessions();
    await client.getSessionLog(SESSION_ID);
    await client.getSession(SESSION_ID);
    await client.getSessionTranscript(SESSION_ID);
    await client.processSession(SESSION_ID);
    await client.markSessionProcessed(SESSION_ID);
    await client.archiveSession(SESSION_ID);
    await client.restoreSession(SESSION_ID);

    const routeSet = new Set(
      calls.map(c => `${c.method} ${normalizePath(new URL(c.url).pathname)}`)
    );
    expect(routeSet).toEqual(
      new Set([
        'GET /api/sessions',
        'GET /api/sessions/:id/log',
        'GET /api/sessions/:id',
        'GET /api/sessions/:id/transcript',
        'POST /api/sessions/:id/process',
        'POST /api/sessions/:id/processed',
        'POST /api/sessions/:id/archive',
        'POST /api/sessions/:id/restore',
      ])
    );
  });

  it('never builds a /sync path', async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl = makeRecordingFetch(calls, () => ({ session: {} }));
    const client = new SwarmClient(
      'coordinator',
      'http://coordinator.test',
      undefined,
      fetchImpl
    );

    await client.listSessions();
    await client.getSessionLog(SESSION_ID);

    expect(calls.every(c => !c.url.includes('/sync'))).toBe(true);
  });
});

describe('drone-swarm CLI --beacon refusal', () => {
  it('exits 1 and prints the read-through message for a refused verb', async () => {
    const calls: RecordedCall[] = [];
    const fetchImpl = makeRecordingFetch(calls);
    const errors: string[] = [];
    const errSpy = vi
      .spyOn(console, 'error')
      .mockImplementation((...args: unknown[]) => {
        errors.push(args.map(String).join(' '));
      });
    try {
      const code = await main(
        ['--beacon', 'http://beacon.test', 'session', 'log', SESSION_ID],
        fetchImpl
      );
      expect(code).toBe(1);
      expect(calls).toHaveLength(0);
      expect(errors.join('\n')).toContain(BEACON_READ_THROUGH_MESSAGE);
    } finally {
      errSpy.mockRestore();
    }
  });
});

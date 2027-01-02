import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import crypto from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { setupDb, teardownDb } from '../setup.js';
import { buildTestApp } from '../app-helper.js';
import { signBeaconPayload, DEFAULT_LOCAL_NODE_DIRS } from 'drone-swarm-common';
import { getBeaconTrust } from '../../src/db/index.js';
import { setLocalNodeDirs } from '../../src/local-node.js';
import {
  _registerTestConnection,
  resetBeaconConnections,
} from '../../src/beacon-ws.js';
import { addSubscriber, removeSubscriber } from '../../src/ws-pubsub.js';
import type { FastifyInstance } from 'fastify';

let app: FastifyInstance;

const localNodeDirs: string[] = [];

async function addLocalIdentity(publicKey: string): Promise<void> {
  const dir = await mkdtemp(path.join(tmpdir(), 'drone-local-node-'));
  localNodeDirs.push(dir);
  await writeFile(
    path.join(dir, 'beacon-identity.json'),
    JSON.stringify({ id: 'local', publicKey })
  );
  setLocalNodeDirs(localNodeDirs);
}

function makeFakeWs() {
  return {
    send: () => {},
    ping: () => {},
    terminate: () => {},
    on: () => {},
    close: () => {},
    readyState: 1,
  } as never;
}

beforeEach(async () => {
  resetBeaconConnections();
  localNodeDirs.length = 0;
  setLocalNodeDirs([]);
  await setupDb();
  app = await buildTestApp();
});

afterEach(async () => {
  await app.close();
  await teardownDb();
  resetBeaconConnections();
  await Promise.all(
    localNodeDirs
      .splice(0)
      .map(dir => rm(dir, { recursive: true, force: true }))
  );
  setLocalNodeDirs([...DEFAULT_LOCAL_NODE_DIRS]);
});

describe('Beacon Routes', () => {
  it('POST /beacons registers a beacon without publicKey', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).id).toBe('b1');
  });

  it('POST /beacons registers a beacon with publicKey as pending (no local identity)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b2',
        name: 'B2',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.status).toBe('pending');
  });

  it('POST /beacons auto-approves a local caller whose key is on disk', async () => {
    await addLocalIdentity('key-local');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b-local',
        name: 'B-Local',
        host: 'localhost',
        port: 3457,
        publicKey: 'key-local',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).status).toBe('approved');
    expect(getBeaconTrust('b-local')!.fingerprintConfirmedAt).not.toBeNull();
  });

  it('POST /beacons stays pending for a remote caller even with a matching local key', async () => {
    await addLocalIdentity('key-remote');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      remoteAddress: '10.0.0.9',
      payload: {
        id: 'b-remote',
        name: 'B-Remote',
        host: '10.0.0.9',
        port: 3457,
        publicKey: 'key-remote',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).status).toBe('pending');
  });

  it('POST /beacons with publicKey mismatch returns 403', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b3',
        name: 'B3',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b3',
        name: 'B3',
        host: 'localhost',
        port: 3457,
        publicKey: 'key2',
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('GET /beacons lists beacons with trust status', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      remoteAddress: '10.0.0.1',
      payload: {
        id: 'b2',
        name: 'B2',
        host: '10.0.0.1',
        port: 3457,
        publicKey: 'key1',
      },
    });
    const res = await app.inject({ method: 'GET', url: '/api/beacons' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(Array.isArray(body)).toBe(true);
    expect(body.length).toBe(2);
    expect(body[0].trustStatus).toBeDefined();
    const b2 = body.find((b: { id: string }) => b.id === 'b2');
    expect(b2.trustStatus).toBe('pending');
  });

  it('GET /beacons/:id returns beacon with trust info', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    const res = await app.inject({ method: 'GET', url: '/api/beacons/b1' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.beaconId).toBe('b1');
  });

  it('GET /beacons/:id returns 404 for missing beacon', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST /beacons/:id/heartbeat updates lastHeartbeat', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/b1/heartbeat',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.id).toBe('b1');
    expect(body.lastHeartbeat).toBeGreaterThan(0);
  });

  it('POST /beacons/:id/heartbeat returns 404 for missing beacon', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/nonexistent/heartbeat',
    });
    expect(res.statusCode).toBe(404);
  });

  it('GET /beacons returns spawnRoots and defaultSpawnRoot when registered', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        spawnRoots: ['/home/user/', '/home/user/Projects/a'],
        defaultSpawnRoot: '/home/user/',
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    const b1 = body.find((b: { id: string }) => b.id === 'b1');
    expect(b1.spawnRoots).toEqual(['/home/user/', '/home/user/Projects/a']);
    expect(b1.defaultSpawnRoot).toBe('/home/user/');
  });

  it('GET /beacons returns spawnRoots when registered via the trust path (publicKey)', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b-trust',
        name: 'B-Trust',
        host: 'localhost',
        port: 3457,
        publicKey: 'key-trust',
        spawnRoots: ['/home/user/'],
        defaultSpawnRoot: '/home/user/',
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    const beacon = body.find((b: { id: string }) => b.id === 'b-trust');
    expect(beacon.spawnRoots).toEqual(['/home/user/']);
    expect(beacon.defaultSpawnRoot).toBe('/home/user/');
  });

  it('GET /beacons reports connected=false when the reverse channel is down', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    const res = await app.inject({ method: 'GET', url: '/api/beacons' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    const b1 = body.find((b: { id: string }) => b.id === 'b1');
    expect(b1.connected).toBe(false);
  });

  it('GET /beacons reports connected=true when the reverse channel is live', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    _registerTestConnection('b1', makeFakeWs());

    const res = await app.inject({ method: 'GET', url: '/api/beacons' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    const b1 = body.find((b: { id: string }) => b.id === 'b1');
    expect(b1.connected).toBe(true);
  });

  it('GET /beacons/:id reports connected from the live reverse channel', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    _registerTestConnection('b1', makeFakeWs());

    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/b1',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.connected).toBe(true);
  });

  // ── Beacon Trust Routes ──

  it('POST /beacons/trust registers trust as pending (no local identity)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).status).toBe('pending');
  });

  it('POST /beacons/trust auto-approves a local caller whose key is on disk', async () => {
    await addLocalIdentity('key-local-trust');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b-local-trust',
        name: 'B-Local',
        host: 'localhost',
        port: 3457,
        publicKey: 'key-local-trust',
      },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).status).toBe('approved');
  });

  it('POST /beacons/trust with public key mismatch returns 403', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key2',
      },
    });
    expect(res.statusCode).toBe(403);
  });

  it('GET /beacons/trust lists trust records', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
    });
    const res = await app.inject({ method: 'GET', url: '/api/beacons/trust' });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /beacons/trust/:id returns trust status', async () => {
    await addLocalIdentity('key-status');
    await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key-status',
      },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/trust/b1',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).status).toBe('approved');
  });

  it('GET /beacons/trust/:id returns 404 for missing trust', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/trust/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /beacons/trust/:id deletes trust', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b1',
        name: 'B1',
        host: 'localhost',
        port: 3457,
        publicKey: 'key1',
      },
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/beacons/trust/b1',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('DELETE /beacons/trust/:id returns 404 for missing trust', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/beacons/trust/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  // ── Approval Routes ──

  it('POST /beacons/trust/:id/approve approves a beacon once its fingerprint is confirmed', async () => {
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      remoteAddress: '10.0.0.1',
      payload: {
        id: 'b1',
        name: 'B1',
        host: '10.0.0.1',
        port: 3457,
        publicKey: 'key1',
        fingerprintConfirmed: true,
      },
    });
    const created = JSON.parse(createRes.body);
    expect(created.status).toBe('pending');

    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/b1/approve',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('POST /beacons/trust/:id/approve returns 404 for a non-pending beacon', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/nonexistent/approve',
    });
    expect(res.statusCode).toBe(404);
  });

  it('POST /beacons/trust/:id/reject rejects a beacon', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons/trust',
      payload: {
        id: 'b1',
        name: 'B1',
        host: '10.0.0.1',
        port: 3457,
        publicKey: 'key1',
      },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/b1/reject',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
  });

  it('POST /beacons/trust/:id/reject returns 404 for missing trust', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/nonexistent/reject',
    });
    expect(res.statusCode).toBe(404);
  });

  // ── Beacon Session Routes ──

  it('POST /beacons/:id/sessions creates a session', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/b1/sessions',
      payload: { id: 's1', agentId: 'agent-1' },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).id).toBe('s1');
  });

  it('POST /beacons/:id/sessions returns 404 for missing beacon', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/nonexistent/sessions',
      payload: { id: 's1', agentId: 'agent-1' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('GET /beacons/:id/sessions lists sessions', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/beacons/b1/sessions',
      payload: { id: 's1', agentId: 'agent-1' },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/b1/sessions',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).length).toBe(1);
  });

  it('GET /beacons/:id/sessions returns 404 for missing beacon', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/nonexistent/sessions',
    });
    expect(res.statusCode).toBe(404);
  });

  it('GET /beacons/:id/sessions/:agentId gets a session', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/beacons/b1/sessions',
      payload: { id: 's1', agentId: 'agent-1' },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/b1/sessions/agent-1',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).id).toBe('s1');
  });

  it('GET /beacons/:id/sessions/:agentId returns 404 for missing session', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/beacons/b1/sessions/nonexistent',
    });
    expect(res.statusCode).toBe(404);
  });

  it('DELETE /beacons/:id/sessions/:agentId ends a session', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    await app.inject({
      method: 'POST',
      url: '/api/beacons/b1/sessions',
      payload: { id: 's1', agentId: 'agent-1' },
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/beacons/b1/sessions/agent-1',
      payload: { disconnectedAt: 1000, durationMs: 5000 },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body);
    expect(body.disconnectedAt).toBe(1000);
    expect(body.durationMs).toBe(5000);
  });

  it('DELETE /beacons/:id/sessions/:agentId returns 404 for missing session', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: { id: 'b1', name: 'B1', host: 'localhost', port: 3457 },
    });
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/beacons/b1/sessions/nonexistent',
      payload: { disconnectedAt: 1000, durationMs: 5000 },
    });
    expect(res.statusCode).toBe(404);
  });

  it('re-registering via the trust path without roots preserves advertised roots', async () => {
    const trustPayload = {
      id: 'b-merge',
      name: 'B-Merge',
      host: 'localhost',
      port: 3457,
      publicKey: 'key-merge',
    };
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        ...trustPayload,
        spawnRoots: ['/home/user/'],
        defaultSpawnRoot: '/home/user/',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: trustPayload,
    });
    const res = await app.inject({ method: 'GET', url: '/api/beacons' });
    const beacon = JSON.parse(res.body).find(
      (b: { id: string }) => b.id === 'b-merge'
    );
    expect(beacon.spawnRoots).toEqual(['/home/user/']);
    expect(beacon.defaultSpawnRoot).toBe('/home/user/');
  });

  it('re-registering via the trust path with new roots replaces advertised roots', async () => {
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b-replace',
        name: 'B-Replace',
        host: 'localhost',
        port: 3457,
        publicKey: 'key-replace',
        spawnRoots: ['/home/user/'],
        defaultSpawnRoot: '/home/user/',
      },
    });
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b-replace',
        name: 'B-Replace',
        host: 'localhost',
        port: 3457,
        publicKey: 'key-replace',
        spawnRoots: ['/opt/work'],
        defaultSpawnRoot: '/opt/work',
      },
    });
    const res = await app.inject({ method: 'GET', url: '/api/beacons' });
    const beacon = JSON.parse(res.body).find(
      (b: { id: string }) => b.id === 'b-replace'
    );
    expect(beacon.spawnRoots).toEqual(['/opt/work']);
    expect(beacon.defaultSpawnRoot).toBe('/opt/work');
  });

  it('registers a local extension with no port as approved and stores port: null', async () => {
    await addLocalIdentity('key-ext');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'mcp-swarm',
        name: 'mcp-swarm',
        host: '127.0.0.1',
        publicKey: 'key-ext',
        extension: { protocolVersion: 1 },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).status).toBe('approved');

    const list = JSON.parse(
      (await app.inject({ method: 'GET', url: '/api/beacons' })).body
    );
    const node = list.find((b: { id: string }) => b.id === 'mcp-swarm');
    expect(node.host).toBe('127.0.0.1');
    expect(node.port).toBeNull();
  });

  it('registers a remote extension as pending (two-signal rule)', async () => {
    await addLocalIdentity('key-ext-remote');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      remoteAddress: '10.0.0.7',
      payload: {
        id: 'ext-remote',
        name: 'ext-remote',
        host: '10.0.0.7',
        publicKey: 'key-ext-remote',
        extension: { protocolVersion: 1 },
      },
    });
    expect(res.statusCode).toBe(201);
    expect(JSON.parse(res.body).status).toBe('pending');
  });

  it('rejects an unsupported extension protocol version with 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'mcp-swarm',
        name: 'mcp-swarm',
        host: '127.0.0.1',
        publicKey: 'key-ext',
        extension: { protocolVersion: 2 },
      },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toContain('protocol version');
  });

  it('preserves the stored port when a re-registration omits it', async () => {
    const payload = {
      id: 'b-port',
      name: 'B-Port',
      host: 'localhost',
      port: 3457,
      publicKey: 'key-port',
    };
    await app.inject({ method: 'POST', url: '/api/beacons', payload });
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      payload: {
        id: 'b-port',
        name: 'B-Port',
        host: 'localhost',
        publicKey: 'key-port',
      },
    });
    const list = JSON.parse(
      (await app.inject({ method: 'GET', url: '/api/beacons' })).body
    );
    const node = list.find((b: { id: string }) => b.id === 'b-port');
    expect(node.port).toBe(3457);
  });
});

describe('beacon view fingerprintConfirmed + confirm-fingerprint announce', () => {
  function makeIdentity() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
    return {
      publicKeyBase64: publicKey
        .export({ type: 'spki', format: 'der' })
        .toString('base64'),
      privateKeyPem: privateKey
        .export({ type: 'pkcs8', format: 'pem' })
        .toString(),
    };
  }

  async function announce(
    beaconId: string,
    identity: ReturnType<typeof makeIdentity>
  ) {
    const timestamp = Date.now();
    const signature = signBeaconPayload(
      identity.privateKeyPem,
      `${beaconId}:${timestamp}`
    );
    return app.inject({
      method: 'POST',
      url: `/api/beacons/trust/${beaconId}/confirm-fingerprint`,
      payload: { beaconId, timestamp, signature },
    });
  }

  it('GET /beacons reports fingerprintConfirmed false before and true after the announce', async () => {
    const identity = makeIdentity();
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      remoteAddress: '10.0.0.1',
      payload: {
        id: 'b1',
        name: 'B1',
        host: '10.0.0.1',
        port: 3457,
        publicKey: identity.publicKeyBase64,
      },
    });

    const before = JSON.parse(
      (await app.inject({ method: 'GET', url: '/api/beacons' })).body
    ).find((b: { id: string }) => b.id === 'b1');
    expect(before.fingerprintConfirmed).toBe(false);

    await announce('b1', identity);

    const after = JSON.parse(
      (await app.inject({ method: 'GET', url: '/api/beacons' })).body
    ).find((b: { id: string }) => b.id === 'b1');
    expect(after.fingerprintConfirmed).toBe(true);
  });

  it('GET /beacons/:id reports fingerprintConfirmed after the announce', async () => {
    const identity = makeIdentity();
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      remoteAddress: '10.0.0.1',
      payload: {
        id: 'b1',
        name: 'B1',
        host: '10.0.0.1',
        port: 3457,
        publicKey: identity.publicKeyBase64,
      },
    });

    await announce('b1', identity);

    const body = JSON.parse(
      (await app.inject({ method: 'GET', url: '/api/beacons/b1' })).body
    );
    expect(body.fingerprintConfirmed).toBe(true);
  });

  it('confirm-fingerprint publishes beacon.fingerprintConfirmed over the pubsub', async () => {
    const identity = makeIdentity();
    await app.inject({
      method: 'POST',
      url: '/api/beacons',
      remoteAddress: '10.0.0.1',
      payload: {
        id: 'b1',
        name: 'B1',
        host: '10.0.0.1',
        port: 3457,
        publicKey: identity.publicKeyBase64,
      },
    });

    const sent: string[] = [];
    const sub = addSubscriber({ send: (m: string) => sent.push(m) } as never);
    try {
      await announce('b1', identity);
    } finally {
      removeSubscriber(sub);
    }

    const event = sent
      .map(m => JSON.parse(m) as { eventType?: string; payload?: unknown })
      .find(m => m.eventType === 'beacon.fingerprintConfirmed');
    expect(event).toBeDefined();
    expect(event!.payload).toEqual({ beaconId: 'b1' });
  });
});

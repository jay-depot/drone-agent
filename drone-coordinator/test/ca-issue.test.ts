import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { setupDb, teardownDb } from './setup.js';
import { buildTestApp } from './app-helper.js';
import {
  registerBeaconTrust,
  approveBeaconById,
  getBeaconTrust,
} from '../src/db/index.js';
import { setSwarmCa } from '../src/ca.js';
import {
  loadOrCreateCaIdentity,
  generateIdentity,
  signBeaconPayload,
} from 'drone-swarm-common';
import type { FastifyInstance } from 'fastify';

const execFileAsync = promisify(execFile);

const dirs: string[] = [];

async function generateCsrPem(privateKeyPem: string, nodeId: string) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-issue-test-'));
  dirs.push(tmpDir);
  const keyPath = path.join(tmpDir, 'key.pem');
  const csrPath = path.join(tmpDir, 'csr.pem');
  await writeFile(keyPath, privateKeyPem, { mode: 0o600 });
  await execFileAsync('openssl', [
    'req',
    '-new',
    '-key',
    keyPath,
    '-subj',
    `/CN=${nodeId}`,
    '-out',
    csrPath,
  ]);
  return readFile(csrPath, 'utf-8');
}

function issueBody(
  nodeId: string,
  csrPem: string,
  overrides: Record<string, unknown> = {}
) {
  const timestamp = Date.now();
  return {
    nodeId,
    timestamp,
    csrPem,
    sig: 'AAAA',
    ...overrides,
  };
}

let app: FastifyInstance;
let configDir: string;

beforeEach(async () => {
  await setupDb();
  configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-issue-ca-'));
  dirs.push(configDir);
  const ca = await loadOrCreateCaIdentity(configDir);
  setSwarmCa(ca);
  app = await buildTestApp();
});

afterEach(async () => {
  await app.close();
  await teardownDb();
  await Promise.all(
    dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

describe('POST /api/beacons/trust/issue', () => {
  it('rejects a request missing required fields (INVALID_REQUEST)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: { nodeId: 'x' },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('INVALID_REQUEST');
  });

  it('rejects a malformed CSR (INVALID_CSR)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: issueBody('beacon-a', 'not a csr at all'),
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('INVALID_CSR');
  });

  it('rejects an unregistered identity key (NODE_NOT_REGISTERED)', async () => {
    const identity = generateIdentity('stranger');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'stranger');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: issueBody('stranger', csrPem),
    });
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).code).toBe('NODE_NOT_REGISTERED');
  });

  it('rejects a pending node (NODE_NOT_APPROVED)', async () => {
    const identity = generateIdentity('pending-node');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'pending-node');
    registerBeaconTrust(
      {
        id: 'pending-node',
        name: 'Pending',
        host: '10.0.0.1',
        port: 3457,
        publicKey: identity.publicKey,
      },
      { socketIsLocal: false }
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: issueBody('pending-node', csrPem),
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('NODE_NOT_APPROVED');
  });

  it('rejects a nodeId that does not match the registered node (NODE_ID_MISMATCH)', async () => {
    const identity = generateIdentity('registered');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'registered');
    registerBeaconTrust({
      id: 'registered',
      name: 'Registered',
      host: 'localhost',
      port: 3457,
      publicKey: identity.publicKey,
      fingerprintConfirmed: true,
    });
    approveBeaconById('registered');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: issueBody('someone-else', csrPem),
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('NODE_ID_MISMATCH');
  });

  it('rejects a stale timestamp (STALE_REQUEST)', async () => {
    const identity = generateIdentity('stale-node');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'stale-node');
    registerBeaconTrust({
      id: 'stale-node',
      name: 'Stale',
      host: 'localhost',
      port: 3457,
      publicKey: identity.publicKey,
      fingerprintConfirmed: true,
    });
    approveBeaconById('stale-node');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: issueBody('stale-node', csrPem, {
        timestamp: Date.now() - 6 * 60_000,
      }),
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('STALE_REQUEST');
  });

  it('rejects a bad signature (INVALID_SIGNATURE)', async () => {
    const identity = generateIdentity('sig-node');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'sig-node');
    registerBeaconTrust({
      id: 'sig-node',
      name: 'Sig',
      host: 'localhost',
      port: 3457,
      publicKey: identity.publicKey,
      fingerprintConfirmed: true,
    });
    approveBeaconById('sig-node');
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: issueBody('sig-node', csrPem, { sig: 'AAAA' }),
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('INVALID_SIGNATURE');
  });

  it('issues a CA-signed client cert on the happy path', async () => {
    const identity = generateIdentity('happy-node');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'happy-node');
    registerBeaconTrust({
      id: 'happy-node',
      name: 'Happy',
      host: 'localhost',
      port: 3457,
      publicKey: identity.publicKey,
      fingerprintConfirmed: true,
    });
    approveBeaconById('happy-node');

    const timestamp = Date.now();
    const sig = signBeaconPayload(
      identity.privateKeyPem,
      `happy-node:${timestamp}:${csrPem}`
    );
    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: { nodeId: 'happy-node', timestamp, csrPem, sig },
    });
    expect(res.statusCode).toBe(201);
    const body = JSON.parse(res.body);
    expect(body.beaconId).toBe('happy-node');

    const leaf = new crypto.X509Certificate(body.certPem);
    const ca = await loadOrCreateCaIdentity(configDir);
    expect(leaf.verify(new crypto.X509Certificate(ca.certs[0]!).publicKey)).toBe(
      true
    );
    expect(leaf.ca).toBe(false);
    expect(leaf.subject).toContain('happy-node');
    expect(body.notAfter).toBe(leaf.validToDate.getTime());
    expect(body.notAfter).toBeGreaterThan(Date.now());
  });

  it('renewal works for an expired-cert node (identity signature only)', async () => {
    // Renewal must not require a client cert at all — the identity-key
    // signature is the credential. This test runs with no TLS socket at all.
    const identity = generateIdentity('renew-node');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'renew-node');
    registerBeaconTrust({
      id: 'renew-node',
      name: 'Renew',
      host: 'localhost',
      port: 3457,
      publicKey: identity.publicKey,
      fingerprintConfirmed: true,
    });
    approveBeaconById('renew-node');
    const firstTimestamp = Date.now();
    const first = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: {
        nodeId: 'renew-node',
        timestamp: firstTimestamp,
        csrPem,
        sig: signBeaconPayload(
          identity.privateKeyPem,
          `renew-node:${firstTimestamp}:${csrPem}`
        ),
      },
    });
    expect(first.statusCode).toBe(201);
    const firstBody = JSON.parse(first.body);

    const secondTimestamp = Date.now();
    const second = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: {
        nodeId: 'renew-node',
        timestamp: secondTimestamp,
        csrPem,
        sig: signBeaconPayload(
          identity.privateKeyPem,
          `renew-node:${secondTimestamp}:${csrPem}`
        ),
      },
    });
    expect(second.statusCode).toBe(201);
    const secondBody = JSON.parse(second.body);
    expect(secondBody.certPem).not.toBe(firstBody.certPem);
    expect(getBeaconTrust('renew-node')).toBeDefined();
  });
});

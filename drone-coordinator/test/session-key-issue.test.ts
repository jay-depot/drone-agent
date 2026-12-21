import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setupDb, teardownDb } from './setup.js';
import { buildTestApp } from './app-helper.js';
import {
  registerBeaconTrust,
  approveBeaconById,
  getSessionKey,
} from '../src/db/index.js';
import { setSwarmCa } from '../src/ca.js';
import { fingerprintPublicKey } from '../src/mtls.js';
import {
  loadOrCreateCaIdentity,
  generateIdentity,
  signBeaconPayload,
  csrPublicKeyBase64,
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

/** Build a signed session-profile issue body for `identity`'s ephemeral CSR. */
async function sessionIssueBody(
  nodeId: string,
  identity: ReturnType<typeof generateIdentity>,
  overrides: Record<string, unknown> = {}
) {
  const ephemeral = generateIdentity('ephemeral');
  const csrPem = await generateCsrPem(ephemeral.privateKeyPem, nodeId);
  const timestamp = Date.now();
  return {
    nodeId,
    timestamp,
    csrPem,
    sig: signBeaconPayload(
      identity.privateKeyPem,
      `${nodeId}:${timestamp}:${csrPem}`
    ),
    profile: 'session',
    ...overrides,
  };
}

function registerApproved(nodeId: string, publicKey: string) {
  registerBeaconTrust({
    id: nodeId,
    name: nodeId,
    host: 'localhost',
    port: 3457,
    publicKey,
    fingerprintConfirmed: true,
  });
  approveBeaconById(nodeId);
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

describe('POST /api/beacons/trust/issue (session profile)', () => {
  it('issues a session key and registers its fingerprint', async () => {
    const identity = generateIdentity('session-node');
    registerApproved('session-node', identity.publicKey);
    const body = await sessionIssueBody('session-node', identity);

    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    const parsed = JSON.parse(res.body);
    expect(parsed.beaconId).toBe('session-node');
    expect(parsed.certPem).toContain('BEGIN CERTIFICATE');

    const csrPubKey = await csrPublicKeyBase64(body.csrPem as string);
    const stored = getSessionKey('session-node');
    expect(stored?.publicKeyFingerprint).toBe(fingerprintPublicKey(csrPubKey));
  });

  it('rejects a bad signature (INVALID_SIGNATURE)', async () => {
    const identity = generateIdentity('bad-sig');
    registerApproved('bad-sig', identity.publicKey);
    const body = await sessionIssueBody('bad-sig', identity, { sig: 'AAAA' });

    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).code).toBe('INVALID_SIGNATURE');
  });

  it('rejects an unapproved node (NODE_NOT_APPROVED)', async () => {
    const identity = generateIdentity('pending-session');
    registerBeaconTrust(
      {
        id: 'pending-session',
        name: 'Pending',
        host: '10.0.0.1',
        port: 3457,
        publicKey: identity.publicKey,
      },
      { autoApprove: false }
    );
    const body = await sessionIssueBody('pending-session', identity);

    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: body,
    });
    expect(res.statusCode).toBe(403);
    expect(JSON.parse(res.body).code).toBe('NODE_NOT_APPROVED');
  });

  it('rejects an unknown node (NODE_NOT_REGISTERED)', async () => {
    const identity = generateIdentity('ghost');
    const body = await sessionIssueBody('ghost', identity);

    const res = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: body,
    });
    expect(res.statusCode).toBe(404);
    expect(JSON.parse(res.body).code).toBe('NODE_NOT_REGISTERED');
  });

  it('a second issue replaces the active key fingerprint', async () => {
    const identity = generateIdentity('replace-node');
    registerApproved('replace-node', identity.publicKey);

    const first = await sessionIssueBody('replace-node', identity);
    const firstRes = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: first,
    });
    expect(firstRes.statusCode).toBe(201);
    const firstFingerprint =
      getSessionKey('replace-node')?.publicKeyFingerprint;

    const second = await sessionIssueBody('replace-node', identity);
    const secondRes = await app.inject({
      method: 'POST',
      url: '/api/beacons/trust/issue',
      payload: second,
    });
    expect(secondRes.statusCode).toBe(201);
    const secondFingerprint =
      getSessionKey('replace-node')?.publicKeyFingerprint;

    expect(secondFingerprint).toBeDefined();
    expect(secondFingerprint).not.toBe(firstFingerprint);
  });
});

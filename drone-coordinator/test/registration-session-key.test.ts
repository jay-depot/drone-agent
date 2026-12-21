import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { setupDb, teardownDb } from './setup.js';
import { buildApp } from '../src/index.js';
import { setSwarmCa } from '../src/ca.js';
import {
  getBeaconTrust,
  registerBeaconTrust,
  approveBeaconById,
} from '../src/db/index.js';
import {
  loadOrCreateCaIdentity,
  createPinnedFetch,
  loadOrCreateTlsIdentity,
  generateIdentity,
  signBeaconPayload,
} from 'drone-swarm-common';

const execFileAsync = promisify(execFile);
const dirs: string[] = [];

async function generateCsrPem(privateKeyPem: string, nodeId: string) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-e2e-sess-'));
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

beforeEach(async () => {
  await setupDb();
});
afterEach(async () => {
  await teardownDb();
  await Promise.all(
    dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))
  );
});

describe('re-registration with a session key (ADR 333)', () => {
  it('admits an already-approved node presenting its ephemeral session key', async () => {
    const configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-e2e-s-'));
    dirs.push(configDir);
    const ca = await loadOrCreateCaIdentity(configDir);
    setSwarmCa(ca);
    const serverTls = await loadOrCreateTlsIdentity(configDir, 'coordinator');

    const app = await buildApp({
      https: {
        cert: Buffer.from(serverTls.certPem),
        key: Buffer.from(serverTls.keyPem),
        ca: ca.certs.map(c => Buffer.from(c)),
      },
      enableMtls: true,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = app.server.address() as AddressInfo;
      const baseUrl = `https://127.0.0.1:${port}`;

      const identity = generateIdentity('beacon-sess');
      registerBeaconTrust({
        id: 'beacon-sess',
        name: 'Sess',
        host: '127.0.0.1',
        port: 3457,
        publicKey: identity.publicKey,
        fingerprintConfirmed: true,
      });
      approveBeaconById('beacon-sess');
      expect(getBeaconTrust('beacon-sess')?.status).toBe('approved');

      const ephemeral = generateIdentity('ephemeral');
      const csrPem = await generateCsrPem(
        ephemeral.privateKeyPem,
        'beacon-sess'
      );
      const timestamp = Date.now();
      const certless = createPinnedFetch({
        baseUrl,
        expectedCertPem: serverTls.certPem,
      });
      const issueRes = await certless('/api/beacons/trust/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId: 'beacon-sess',
          timestamp,
          csrPem,
          sig: signBeaconPayload(
            identity.privateKeyPem,
            `beacon-sess:${timestamp}:${csrPem}`
          ),
          profile: 'session',
        }),
      });
      expect(issueRes.status).toBe(201);
      const issued = (await issueRes.json()) as { certPem: string };

      const sessionFetch = createPinnedFetch({
        baseUrl,
        expectedCertPem: serverTls.certPem,
        tlsIdentity: {
          certPem: issued.certPem,
          keyPem: ephemeral.privateKeyPem,
        },
      });
      const regRes = await sessionFetch('/api/beacons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'beacon-sess',
          name: 'Sess',
          host: '127.0.0.1',
          port: 3457,
          publicKey: identity.publicKey,
          fingerprintConfirmed: true,
        }),
      });
      const text = await regRes.text();
      expect(regRes.status, text).toBe(201);
      expect(JSON.parse(text).status).toBe('approved');
    } finally {
      await app.close();
    }
  });

  it('still refuses a session key that belongs to a DIFFERENT node', async () => {
    const configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-e2e-x-'));
    dirs.push(configDir);
    const ca = await loadOrCreateCaIdentity(configDir);
    setSwarmCa(ca);
    const serverTls = await loadOrCreateTlsIdentity(configDir, 'coordinator');

    const app = await buildApp({
      https: {
        cert: Buffer.from(serverTls.certPem),
        key: Buffer.from(serverTls.keyPem),
        ca: ca.certs.map(c => Buffer.from(c)),
      },
      enableMtls: true,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = app.server.address() as AddressInfo;
      const baseUrl = `https://127.0.0.1:${port}`;

      const victim = generateIdentity('victim');
      registerBeaconTrust({
        id: 'victim',
        name: 'Victim',
        host: '127.0.0.1',
        port: 3457,
        publicKey: victim.publicKey,
        fingerprintConfirmed: true,
      });
      approveBeaconById('victim');

      const attacker = generateIdentity('attacker');
      registerBeaconTrust({
        id: 'attacker',
        name: 'Attacker',
        host: '127.0.0.1',
        port: 3457,
        publicKey: attacker.publicKey,
        fingerprintConfirmed: true,
      });
      approveBeaconById('attacker');

      const ephemeral = generateIdentity('ephemeral');
      const csrPem = await generateCsrPem(ephemeral.privateKeyPem, 'attacker');
      const timestamp = Date.now();
      const certless = createPinnedFetch({
        baseUrl,
        expectedCertPem: serverTls.certPem,
      });
      const issueRes = await certless('/api/beacons/trust/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId: 'attacker',
          timestamp,
          csrPem,
          sig: signBeaconPayload(
            attacker.privateKeyPem,
            `attacker:${timestamp}:${csrPem}`
          ),
          profile: 'session',
        }),
      });
      expect(issueRes.status).toBe(201);
      const issued = (await issueRes.json()) as { certPem: string };

      // Attacker presents its own valid session cert but claims the victim's id.
      const sessionFetch = createPinnedFetch({
        baseUrl,
        expectedCertPem: serverTls.certPem,
        tlsIdentity: {
          certPem: issued.certPem,
          keyPem: ephemeral.privateKeyPem,
        },
      });
      const regRes = await sessionFetch('/api/beacons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'victim',
          name: 'Victim',
          host: '127.0.0.1',
          port: 3457,
          publicKey: victim.publicKey,
          fingerprintConfirmed: true,
        }),
      });
      expect(regRes.status).toBe(403);
    } finally {
      await app.close();
    }
  });
});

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
  signCsr,
  createPinnedFetch,
  fingerprintCertPem,
  loadOrCreateTlsIdentity,
  generateIdentity,
  signBeaconPayload,
} from 'drone-swarm-common';
import type { TlsIdentity } from 'drone-swarm-common/tls';

const execFileAsync = promisify(execFile);

const dirs: string[] = [];

async function generateCsrPem(privateKeyPem: string, nodeId: string) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ca-e2e-'));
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
    dirs.splice(0).map(dir => rm(dir, { recursive: true, force: true }))
  );
});

describe('CA-issued registration (real TLS)', () => {
  it('admits a CA-certed node and anchors it by its registered public key', async () => {
    const configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-e2e-ca-'));
    dirs.push(configDir);
    const ca = await loadOrCreateCaIdentity(configDir);
    const serverTls = await loadOrCreateTlsIdentity(configDir, 'coordinator');

    const app = await buildApp({
      https: {
        cert: Buffer.from(serverTls.certPem),
        key: Buffer.from(serverTls.keyPem),
        ca: ca.certs.map(cert => Buffer.from(cert)),
      },
      enableMtls: true,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = app.server.address() as AddressInfo;
      const baseUrl = `https://127.0.0.1:${port}`;

      const identity = generateIdentity('beacon-e2e');
      const csrPem = await generateCsrPem(identity.privateKeyPem, 'beacon-e2e');
      const { certPem } = await signCsr(ca, csrPem, 24);
      const clientIdentity: TlsIdentity = {
        certPath: '',
        keyPath: '',
        fingerprint: fingerprintCertPem(certPem),
        certPem,
        keyPem: identity.privateKeyPem,
      };

      const fetchFn = createPinnedFetch({
        baseUrl,
        expectedCertPem: serverTls.certPem,
        tlsIdentity: clientIdentity,
      });
      const res = await fetchFn('/api/beacons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'beacon-e2e',
          name: 'E2E Beacon',
          host: '127.0.0.1',
          port: 3457,
          publicKey: identity.publicKey,
        }),
      });
      expect(res.status).toBe(201);

      const trust = getBeaconTrust('beacon-e2e');
      expect(trust).toBeDefined();
      expect(trust?.publicKey).toBe(identity.publicKey);
    } finally {
      await app.close();
    }
  });

  it('treats a non-CA (self-signed) cert as no certificate presented', async () => {
    const configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-e2e-spoof-'));
    dirs.push(configDir);
    const ca = await loadOrCreateCaIdentity(configDir);
    const serverTls = await loadOrCreateTlsIdentity(configDir, 'coordinator');
    const rogueClient = await loadOrCreateTlsIdentity(configDir, 'rogue');

    const app = await buildApp({
      https: {
        cert: Buffer.from(serverTls.certPem),
        key: Buffer.from(serverTls.keyPem),
        ca: ca.certs.map(cert => Buffer.from(cert)),
      },
      enableMtls: true,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = app.server.address() as AddressInfo;
      const baseUrl = `https://127.0.0.1:${port}`;

      const fetchFn = createPinnedFetch({
        baseUrl,
        expectedCertPem: serverTls.certPem,
        tlsIdentity: rogueClient,
      });
      const res = await fetchFn('/api/beacons', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          id: 'beacon-spoof',
          name: 'Spoof Beacon',
          host: '127.0.0.1',
          port: 3457,
          publicKey: 'victim-public-key',
        }),
      });
      // The rogue cert does not chain to the CA, so it proves nothing: the
      // registration proceeds unproven and lands `pending`.
      expect(res.status).toBe(201);
      const body = (await res.json()) as { status: string };
      expect(body.status).toBe('pending');
      const trust = getBeaconTrust('beacon-spoof');
      expect(trust?.publicKey).toBe('victim-public-key');
      expect(trust?.status).toBe('pending');
    } finally {
      await app.close();
    }
  });

  it('issues a client cert to a certless approved node through the middleware (ADR 317)', async () => {
    const configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-e2e-issue-'));
    dirs.push(configDir);
    const ca = await loadOrCreateCaIdentity(configDir);
    setSwarmCa(ca);
    const serverTls = await loadOrCreateTlsIdentity(configDir, 'coordinator');

    const app = await buildApp({
      https: {
        cert: Buffer.from(serverTls.certPem),
        key: Buffer.from(serverTls.keyPem),
        ca: ca.certs.map(cert => Buffer.from(cert)),
      },
      enableMtls: true,
    });
    await app.listen({ port: 0, host: '127.0.0.1' });
    try {
      const { port } = app.server.address() as AddressInfo;
      const baseUrl = `https://127.0.0.1:${port}`;

      // Registered + approved node with NO client certificate: renewal must
      // not deadlock on an expired or absent cert (D7).
      const identity = generateIdentity('certless-node');
      registerBeaconTrust({
        id: 'certless-node',
        name: 'Certless',
        host: '127.0.0.1',
        port: 3457,
        publicKey: identity.publicKey,
        fingerprintConfirmed: true,
      });
      approveBeaconById('certless-node');

      const csrPem = await generateCsrPem(
        identity.privateKeyPem,
        'certless-node'
      );
      const timestamp = Date.now();
      const sig = signBeaconPayload(
        identity.privateKeyPem,
        `certless-node:${timestamp}:${csrPem}`
      );

      // Certless pinned fetch: no tlsIdentity at all.
      const fetchFn = createPinnedFetch({
        baseUrl,
        expectedCertPem: serverTls.certPem,
      });
      const res = await fetchFn('/api/beacons/trust/issue', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          nodeId: 'certless-node',
          timestamp,
          csrPem,
          sig,
        }),
      });
      expect(res.status).toBe(201);
      const body = (await res.json()) as { certPem: string; notAfter: number };
      expect(body.certPem).toContain('BEGIN CERTIFICATE');
      expect(body.notAfter).toBeGreaterThan(Date.now());
    } finally {
      await app.close();
    }
  });
});

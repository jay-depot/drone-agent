import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, stat, readFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateIdentity } from '../src/identity.js';
import {
  loadOrCreateCaIdentity,
  signCsr,
  csrPublicKeyBase64,
} from '../src/ca.js';

const execFileAsync = promisify(execFile);

async function generateCsrPem(privateKeyPem: string, nodeId: string) {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ca-test-'));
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
  const csrPem = await readFile(csrPath, 'utf-8');
  await rm(tmpDir, { recursive: true, force: true });
  return csrPem;
}

describe('Swarm CA', () => {
  let configDir: string;

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ca-'));
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  it('generates a self-signed CA key pair with a 0600 key', async () => {
    // Pre-create the key file world-readable: openssl genpkey truncates in
    // place, so the write alone would keep 0644 and only the chmod call in
    // loadOrCreateCaIdentity can bring the mode to 0600. This keeps the test
    // discriminating (openssl writes fresh keys 0600 by itself).
    const keyPath = path.join(configDir, 'coordinator-ca-key.pem');
    await writeFile(keyPath, 'placeholder', { mode: 0o644 });
    const ca = await loadOrCreateCaIdentity(configDir);
    expect(ca.keyPem).toContain('BEGIN PRIVATE KEY');
    expect(ca.certs).toHaveLength(1);
    expect(ca.certs[0]).toContain('BEGIN CERTIFICATE');
    expect(ca.certPath).toMatch(/coordinator-ca-cert\.pem$/);
    expect(ca.keyPath).toMatch(/coordinator-ca-key\.pem$/);

    const mode = (await stat(ca.keyPath)).mode & 0o777;
    expect(mode).toBe(0o600);

    const caCert = new crypto.X509Certificate(ca.certs[0] as string);
    expect(caCert.ca).toBe(true);
    expect(caCert.subject).toContain('drone-swarm-ca');
    expect(caCert.issuer).toBe(caCert.subject);
  });

  it('self-heals a world-readable CA key on load', async () => {
    const source = await loadOrCreateCaIdentity(
      await mkdtemp(path.join(os.tmpdir(), 'drone-ca-src-'))
    );
    const keyPath = path.join(configDir, 'coordinator-ca-key.pem');
    const certPath = path.join(configDir, 'coordinator-ca-cert.pem');
    await writeFile(keyPath, 'stale PRIVATE KEY body', { mode: 0o644 });
    await writeFile(certPath, source.certs.join(''), { mode: 0o644 });

    const ca = await loadOrCreateCaIdentity(configDir);
    expect(ca.keyPem).toBe('stale PRIVATE KEY body');
    expect((await stat(keyPath)).mode & 0o777).toBe(0o600);
    expect((await stat(certPath)).mode & 0o777).toBe(0o644);
  });

  it('reloads an existing CA instead of regenerating', async () => {
    const first = await loadOrCreateCaIdentity(configDir);
    const second = await loadOrCreateCaIdentity(configDir);
    expect(second.keyPem).toBe(first.keyPem);
    expect(second.certs).toEqual(first.certs);
  });

  it('parses a cert bundle with the current cert first', async () => {
    const first = await loadOrCreateCaIdentity(configDir);
    const otherDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ca-b-'));
    try {
      const second = await loadOrCreateCaIdentity(otherDir);
      await writeFile(
        first.certPath,
        `${first.certs.join('')}${second.certs.join('')}`
      );
      const reloaded = await loadOrCreateCaIdentity(configDir);
      expect(reloaded.certs).toHaveLength(2);
      expect(reloaded.certs[0]).toBe(first.certs[0]);
      expect(reloaded.certs[1]).toContain('BEGIN CERTIFICATE');
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }
  });

  it('signs a CSR into a leaf cert that chains to the CA', async () => {
    const ca = await loadOrCreateCaIdentity(configDir);
    const identity = generateIdentity('node-a');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'node-a');

    const { certPem, notAfter } = await signCsr(ca, csrPem, 24);
    const leaf = new crypto.X509Certificate(certPem);
    const caCert = new crypto.X509Certificate(ca.certs[0] as string);

    expect(leaf.ca).toBe(false);
    expect(leaf.subject).toContain('node-a');
    expect(leaf.verify(caCert.publicKey)).toBe(true);
    expect(leaf.validToDate.getTime()).toBe(notAfter);
    const spanMs = notAfter - leaf.validFromDate.getTime();
    expect(spanMs).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(spanMs).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
  });

  it('does not chain a leaf signed by another CA', async () => {
    const ca = await loadOrCreateCaIdentity(configDir);
    const otherDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ca-c-'));
    try {
      const other = await loadOrCreateCaIdentity(otherDir);
      const identity = generateIdentity('node-b');
      const csrPem = await generateCsrPem(identity.privateKeyPem, 'node-b');
      const { certPem } = await signCsr(ca, csrPem, 24);
      const foreignCa = new crypto.X509Certificate(other.certs[0] as string);
      expect(
        new crypto.X509Certificate(certPem).verify(foreignCa.publicKey)
      ).toBe(false);
    } finally {
      await rm(otherDir, { recursive: true, force: true });
    }
  });

  it('signs with a day-granular lifetime for sub-day ttls', async () => {
    const ca = await loadOrCreateCaIdentity(configDir);
    const identity = generateIdentity('node-c');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'node-c');
    const { certPem, notAfter } = await signCsr(ca, csrPem, 1);
    const leaf = new crypto.X509Certificate(certPem);
    const spanMs = notAfter - leaf.validFromDate.getTime();
    expect(spanMs).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(spanMs).toBeLessThanOrEqual(25 * 60 * 60 * 1000);
  });

  it('extracts the CSR public key in SwarmNodeIdentity form', async () => {
    const identity = generateIdentity('node-d');
    const csrPem = await generateCsrPem(identity.privateKeyPem, 'node-d');
    const pubKey = await csrPublicKeyBase64(csrPem);
    expect(pubKey).toBe(identity.publicKey);
  });
});

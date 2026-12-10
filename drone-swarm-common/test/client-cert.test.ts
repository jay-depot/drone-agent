import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { generateIdentity } from '../src/identity.js';
import { csrPublicKeyBase64 } from '../src/ca.js';
import { generateCsr, loadOrIssueClientCert } from '../src/client-cert.js';

const execFileAsync = promisify(execFile);

const CACHE_FILENAME = 'node-client-cert.pem';

function toOpenSSLDate(epochMs: number): string {
  return (
    new Date(epochMs).toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  );
}

/** Forge a real (self-signed) leaf PEM so the module's parse guard accepts it. */
async function forgeLeafPem(
  privateKeyPem: string,
  nodeId: string,
  opts: { notBefore?: number; notAfter?: number } = {}
): Promise<string> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-cc-leaf-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const csrPath = path.join(tmpDir, 'csr.pem');
  const leafPath = path.join(tmpDir, 'leaf.pem');
  try {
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
    const args = ['x509', '-req', '-in', csrPath, '-signkey', keyPath];
    if (opts.notBefore !== undefined) {
      args.push('-not_before', toOpenSSLDate(opts.notBefore));
    }
    if (opts.notAfter !== undefined) {
      args.push('-not_after', toOpenSSLDate(opts.notAfter));
    }
    args.push('-out', leafPath);
    await execFileAsync('openssl', args);
    return await readFile(leafPath, 'utf-8');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

async function forgeCachedCert(
  configDir: string,
  nodeId: string,
  privateKeyPem: string,
  opts: { notBefore: number; notAfter: number }
): Promise<void> {
  const leafPem = await forgeLeafPem(privateKeyPem, nodeId, opts);
  await writeFile(
    path.join(configDir, CACHE_FILENAME),
    `${leafPem}\n${privateKeyPem}`,
    { mode: 0o600 }
  );
}

describe('generateCsr', () => {
  it('produces a CSR wrapping the identity key', async () => {
    const identity = generateIdentity('csr-node');
    const csrPem = await generateCsr('csr-node', identity.privateKeyPem);
    expect(csrPem).toContain('CERTIFICATE REQUEST');
    expect(await csrPublicKeyBase64(csrPem)).toBe(identity.publicKey);
  });

  it('rejects a nodeId with newlines', async () => {
    const identity = generateIdentity('bad');
    await expect(
      generateCsr('bad\nnode', identity.privateKeyPem)
    ).rejects.toThrow(/nodeId/);
  });
});

describe('loadOrIssueClientCert', () => {
  let configDir: string;
  let identity: ReturnType<typeof generateIdentity>;

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-cc-'));
    identity = generateIdentity('cache-node');
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  /** Fake issuer: ignores the CSR and hands back a real forged leaf. */
  function fakeIssue(notBefore?: number, notAfter?: number) {
    return vi.fn(async () => {
      const certPem = await forgeLeafPem(
        identity.privateKeyPem,
        'cache-node',
        { notBefore, notAfter }
      );
      const notAfterMs = new crypto.X509Certificate(
        certPem
      ).validToDate.getTime();
      return { certPem, notAfter: notAfterMs };
    });
  }

  it('issues and caches when no cache file exists', async () => {
    const issue = fakeIssue();
    const cert = await loadOrIssueClientCert({
      configDir,
      nodeId: 'cache-node',
      identity,
      issue,
    });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(cert?.certPem).toContain('BEGIN CERTIFICATE');
    expect(cert?.keyPem).toBe(identity.privateKeyPem);
    const raw = await readFile(path.join(configDir, CACHE_FILENAME), 'utf-8');
    expect(raw).toContain('BEGIN CERTIFICATE');
    expect((await stat(path.join(configDir, CACHE_FILENAME))).mode & 0o777).toBe(
      0o600
    );
  });

  it('returns a fresh cache without reissuing', async () => {
    await forgeCachedCert(configDir, 'cache-node', identity.privateKeyPem, {
      notBefore: Date.now() - 3_600_000,
      notAfter: Date.now() + 20 * 3_600_000,
    });
    const issue = fakeIssue();
    const cert = await loadOrIssueClientCert({
      configDir,
      nodeId: 'cache-node',
      identity,
      issue,
    });
    expect(issue).not.toHaveBeenCalled();
    expect(cert?.certPem).toContain('BEGIN CERTIFICATE');
    expect(cert?.keyPem).toBe(identity.privateKeyPem);
  });

  it('reissues when the cached cert has less than half its lifetime left', async () => {
    // Span 3 h, remaining ~1 h < span/2 (1.5 h) -> stale.
    await forgeCachedCert(configDir, 'cache-node', identity.privateKeyPem, {
      notBefore: Date.now() - 2 * 3_600_000,
      notAfter: Date.now() + 3_600_000,
    });
    const issue = fakeIssue();
    const cert = await loadOrIssueClientCert({
      configDir,
      nodeId: 'cache-node',
      identity,
      issue,
    });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(cert?.certPem).not.toContain('not_before');
    const raw = await readFile(path.join(configDir, CACHE_FILENAME), 'utf-8');
    const cachedCert = new crypto.X509Certificate(raw);
    // The new cache must be fresher than the stale fixture: its remaining
    // lifetime exceeds half of its own span.
    const span = cachedCert.validToDate.getTime() - cachedCert.validFromDate.getTime();
    expect(cachedCert.validToDate.getTime() - Date.now()).toBeGreaterThan(
      span / 2
    );
  });

  it('keeps a still-valid cached cert when reissue fails (fail-soft)', async () => {
    await forgeCachedCert(configDir, 'cache-node', identity.privateKeyPem, {
      notBefore: Date.now() - 2 * 3_600_000,
      notAfter: Date.now() + 3_600_000,
    });
    const issue = vi.fn(async () => {
      throw new Error('coordinator unreachable');
    });
    const cert = await loadOrIssueClientCert({
      configDir,
      nodeId: 'cache-node',
      identity,
      issue,
    });
    expect(cert?.certPem).toContain('BEGIN CERTIFICATE');
    expect(cert?.keyPem).toBe(identity.privateKeyPem);
  });

  it('returns undefined when the cached cert is expired and reissue fails', async () => {
    await forgeCachedCert(configDir, 'cache-node', identity.privateKeyPem, {
      notBefore: Date.now() - 2 * 3_600_000,
      notAfter: Date.now() - 3_600_000,
    });
    const issue = vi.fn(async () => {
      throw new Error('coordinator unreachable');
    });
    const cert = await loadOrIssueClientCert({
      configDir,
      nodeId: 'cache-node',
      identity,
      issue,
    });
    expect(cert).toBeUndefined();
  });

  it('returns undefined when there is no cache and issuance fails', async () => {
    const issue = vi.fn(async () => {
      throw new Error('coordinator unreachable');
    });
    const cert = await loadOrIssueClientCert({
      configDir,
      nodeId: 'cache-node',
      identity,
      issue,
    });
    expect(cert).toBeUndefined();
  });

  it('treats a corrupt cache file as absent', async () => {
    await writeFile(
      path.join(configDir, CACHE_FILENAME),
      'garbage, not a pem',
      { mode: 0o600 }
    );
    const issue = fakeIssue();
    const cert = await loadOrIssueClientCert({
      configDir,
      nodeId: 'cache-node',
      identity,
      issue,
    });
    expect(issue).toHaveBeenCalledTimes(1);
    expect(cert?.certPem).toContain('BEGIN CERTIFICATE');
  });
});

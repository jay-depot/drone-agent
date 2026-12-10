import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { generateIdentity } from 'drone-swarm-common';
import { createClientCertEnrollment } from '../src/client-cert-enrollment.js';

const execFileAsync = promisify(execFile);

function toOpenSSLDate(epochMs: number): string {
  return (
    new Date(epochMs).toISOString().replace(/[-:T]/g, '').slice(0, 14) + 'Z'
  );
}

/** Forge a real parseable leaf PEM (the cache module parses before caching). */
async function forgeLeafPem(
  privateKeyPem: string,
  nodeId: string,
  opts: { notBefore?: number; notAfter?: number } = {}
): Promise<string> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-enroll-leaf-'));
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

// The plain-HTTP skip is enforced at the call site (drone-beacon/src/index.ts
// only creates the enrollment when coordinatorUseHttps is on); this suite
// covers the module's own contract.
describe('client-cert enrollment', () => {
  let configDir: string;
  let identity: ReturnType<typeof generateIdentity>;
  const LEGACY_CERT = 'LEGACY-RSA-CERT-PEM';

  beforeEach(async () => {
    configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-enroll-'));
    identity = generateIdentity('enroll-node');
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
  });

  function makeIssue(notBefore?: number, notAfter?: number) {
    return vi.fn(async () => {
      const certPem = await forgeLeafPem(
        identity.privateKeyPem,
        'enroll-node',
        { notBefore, notAfter }
      );
      return { certPem, notAfter: Date.now() + 86_400_000 };
    });
  }

  it('enrolls when approved: installs the CA cert into the holder', async () => {
    const holder = { certPem: LEGACY_CERT, keyPem: 'legacy-key' };
    const onEnrolled = vi.fn();
    const enrollment = createClientCertEnrollment({
      configDir,
      nodeId: 'enroll-node',
      identity,
      issue: makeIssue(),
      holder,
      onEnrolled,
    });

    const held = await enrollment.runOnce();
    expect(held).toBe(true);
    expect(holder.certPem).toContain('BEGIN CERTIFICATE');
    expect(holder.certPem).not.toBe(LEGACY_CERT);
    expect(holder.keyPem).toBe(identity.privateKeyPem);
    expect(onEnrolled).toHaveBeenCalledTimes(1);
  });

  it('holder mutation is visible to a per-request reader (fake fetch)', async () => {
    const holder = { certPem: LEGACY_CERT, keyPem: 'legacy-key' };
    // A pinned fetch reads the holder at call time, so a swap must be
    // observable without recreating anything.
    const fakeFetch = () => `presenting:${holder.certPem.slice(0, 60)}`;
    expect(fakeFetch()).toBe('presenting:LEGACY-RSA-CERT-PEM');

    const enrollment = createClientCertEnrollment({
      configDir,
      nodeId: 'enroll-node',
      identity,
      issue: makeIssue(),
      holder,
    });
    await enrollment.runOnce();
    expect(fakeFetch()).toMatch(/^presenting:-----BEGIN CERTIFICATE/);
  });

  it('returns false, keeps the legacy pair, and retries in 60 s when issuance is refused', async () => {
    const holder = { certPem: LEGACY_CERT, keyPem: 'legacy-key' };
    const issue = vi.fn(async () => undefined); // 403: pending approval
    const enrollment = createClientCertEnrollment({
      configDir,
      nodeId: 'enroll-node',
      identity,
      issue,
      holder,
    });

    const held = await enrollment.runOnce();
    expect(held).toBe(false);
    expect(holder.certPem).toBe(LEGACY_CERT);
    expect(enrollment.nextDelayMs()).toBe(60_000);
  });

  it('renews on the min(span/4, 1h) schedule once enrolled', async () => {
    const holder = { certPem: LEGACY_CERT, keyPem: 'legacy-key' };
    // 2 h span -> span/4 = 30 min (below the 1 h cap).
    const enrollment = createClientCertEnrollment({
      configDir,
      nodeId: 'enroll-node',
      identity,
      issue: makeIssue(
        Date.now(),
        Date.now() + 2 * 3_600_000
      ),
      holder,
    });
    await enrollment.runOnce();
    expect(enrollment.nextDelayMs()).toBe(30 * 60_000);

    // A 24 h cert caps at the 1 h maximum.
    const configDir2 = await mkdtemp(path.join(os.tmpdir(), 'drone-enroll2-'));
    const holder2 = { certPem: LEGACY_CERT, keyPem: 'legacy-key' };
    try {
      const enrollment2 = createClientCertEnrollment({
        configDir: configDir2,
        nodeId: 'enroll-node',
        identity,
        issue: makeIssue(),
        holder: holder2,
      });
      await enrollment2.runOnce();
      expect(enrollment2.nextDelayMs()).toBe(3_600_000);
    } finally {
      await rm(configDir2, { recursive: true, force: true });
    }
  });

  it('does not reinstall or re-notify while the cert is unchanged', async () => {
    const holder = { certPem: LEGACY_CERT, keyPem: 'legacy-key' };
    const onEnrolled = vi.fn();
    const issue = makeIssue();
    const enrollment = createClientCertEnrollment({
      configDir,
      nodeId: 'enroll-node',
      identity,
      issue,
      holder,
      onEnrolled,
    });

    await enrollment.runOnce();
    const installedAfterFirst = holder.certPem;
    // Second pass: the cache is fresh, so issue is not called again and the
    // holder keeps the same cert (no spurious swap/notify).
    await enrollment.runOnce();
    expect(issue).toHaveBeenCalledTimes(1);
    expect(holder.certPem).toBe(installedAfterFirst);
    expect(onEnrolled).toHaveBeenCalledTimes(1);
  });

  it('stop() prevents the scheduled follow-up run', async () => {
    const holder = { certPem: LEGACY_CERT, keyPem: 'legacy-key' };
    const issue = makeIssue();
    const enrollment = createClientCertEnrollment({
      configDir,
      nodeId: 'enroll-node',
      identity,
      issue,
      holder,
    });
    enrollment.start(5);
    enrollment.stop();
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(issue).not.toHaveBeenCalled();
  });
});

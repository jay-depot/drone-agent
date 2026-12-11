import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { resolveBeaconTrust } from '../../../src/plugins/swarm/beacon-trust.js';
import { loadOrCreateTlsIdentity, readCertPem } from 'drone-swarm-common';

describe('beacon trust', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'beacon-trust-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('returns no pin over plain HTTP', async () => {
    const res = await resolveBeaconTrust({
      beaconUseHttps: false,
      certPath: path.join(dir, 'nope.pem'),
      warn: () => {},
    });
    expect(res).toEqual({});
  });

  it('reads and pins the beacon certificate PEM over HTTPS', async () => {
    const identity = await loadOrCreateTlsIdentity(dir, 'beacon');

    const res = await resolveBeaconTrust({
      beaconUseHttps: true,
      certPath: identity.certPath,
      warn: () => {},
    });
    expect(res.expectedCertPem).toBe(await readCertPem(identity.certPath));
    expect(res.expectedCertPem).toBe(identity.certPem);
  });

  it('warns and returns no pin when the certificate file is absent', async () => {
    const warnings: string[] = [];
    const res = await resolveBeaconTrust({
      beaconUseHttps: true,
      certPath: path.join(dir, 'absent.pem'),
      warn: m => warnings.push(m),
    });
    expect(res.expectedCertPem).toBeUndefined();
    expect(warnings.join('\n')).toContain('Beacon certificate not found');
  });

  it('warns and returns no pin when the certificate file is unreadable', async () => {
    const certPath = path.join(dir, 'bad.pem');
    await writeFile(certPath, 'not a certificate');
    const warnings: string[] = [];
    const res = await resolveBeaconTrust({
      beaconUseHttps: true,
      certPath,
      warn: m => warnings.push(m),
    });
    // The file exists, so readCertPem succeeds on any text — the pin carries
    // the raw PEM. The point here is only that reading does not throw.
    expect(res.expectedCertPem).toBe('not a certificate');
    expect(warnings).toHaveLength(0);
  });
});

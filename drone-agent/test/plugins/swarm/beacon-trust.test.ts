import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtemp, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  loadBeaconTrust,
  saveBeaconTrust,
  isLoopbackHost,
  resolveBeaconTrust,
} from '../../../src/plugins/swarm/beacon-trust.js';

const FP = 'ab'.repeat(32);

describe('beacon trust', () => {
  let dir: string;

  beforeEach(async () => {
    dir = await mkdtemp(path.join(os.tmpdir(), 'beacon-trust-'));
  });

  afterEach(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('isLoopbackHost recognises local hostnames', () => {
    expect(isLoopbackHost('localhost')).toBe(true);
    expect(isLoopbackHost('127.0.0.1')).toBe(true);
    expect(isLoopbackHost('::1')).toBe(true);
    expect(isLoopbackHost('beacon.example')).toBe(false);
  });

  it('returns no pin over plain HTTP', async () => {
    const res = await resolveBeaconTrust({
      baseUrl: 'http://h:1',
      beaconHost: 'h',
      beaconUseHttps: false,
      certPath: path.join(dir, 'nope.pem'),
      trustDir: dir,
      warn: () => {},
    });
    expect(res).toEqual({});
  });

  it('reads and pins the local beacon certificate on loopback', async () => {
    // Generate a real self-signed cert with openssl via the shared helper.
    const { loadOrCreateTlsIdentity, fingerprintCertPem } =
      await import('drone-swarm-common/tls');
    const identity = await loadOrCreateTlsIdentity(dir, 'beacon');

    const res = await resolveBeaconTrust({
      baseUrl: 'https://localhost:3457',
      beaconHost: 'localhost',
      beaconUseHttps: true,
      certPath: identity.certPath,
      trustDir: dir,
      warn: () => {},
    });
    expect(res.expectedFingerprint).toBe(fingerprintCertPem(identity.certPem));
    expect(res.onFirstFingerprint).toBeUndefined();
  });

  it('uses the stored fingerprint for a remote beacon', async () => {
    await saveBeaconTrust(dir, {
      beaconUrl: 'https://beacon.example:3457',
      tlsFingerprint: FP,
    });
    const res = await resolveBeaconTrust({
      baseUrl: 'https://beacon.example:3457',
      beaconHost: 'beacon.example',
      beaconUseHttps: true,
      certPath: path.join(dir, 'absent.pem'),
      trustDir: dir,
      warn: () => {},
    });
    expect(res.expectedFingerprint).toBe(FP);
  });

  it('falls back to TOFU for a remote beacon with no stored fingerprint', async () => {
    const warnings: string[] = [];
    const res = await resolveBeaconTrust({
      baseUrl: 'https://beacon.example:3457',
      beaconHost: 'beacon.example',
      beaconUseHttps: true,
      certPath: path.join(dir, 'absent.pem'),
      trustDir: dir,
      warn: m => warnings.push(m),
    });
    expect(res.expectedFingerprint).toBeUndefined();
    expect(typeof res.onFirstFingerprint).toBe('function');

    res.onFirstFingerprint?.(FP);
    expect(warnings.join('\n')).toContain('TOFU');
    // The observation is persisted for the next connection.
    await new Promise(r => setTimeout(r, 20));
    expect(await loadBeaconTrust(dir)).toEqual({
      beaconUrl: 'https://beacon.example:3457',
      tlsFingerprint: FP,
    });
  });

  it('loadBeaconTrust returns undefined for a missing file', async () => {
    expect(await loadBeaconTrust(path.join(dir, 'missing'))).toBeUndefined();
  });

  it('saveBeaconTrust writes a readable record', async () => {
    await mkdir(path.join(dir, 'sub'), { recursive: true });
    await saveBeaconTrust(path.join(dir, 'sub'), {
      beaconUrl: 'https://h:1',
      tlsFingerprint: FP,
    });
    expect(await loadBeaconTrust(path.join(dir, 'sub'))).toEqual({
      beaconUrl: 'https://h:1',
      tlsFingerprint: FP,
    });
  });

  it('warns but does not throw when the local cert is unreadable', async () => {
    const certPath = path.join(dir, 'bad.pem');
    await writeFile(certPath, 'not a certificate');
    const warnings: string[] = [];
    const res = await resolveBeaconTrust({
      baseUrl: 'https://localhost:3457',
      beaconHost: 'localhost',
      beaconUseHttps: true,
      certPath,
      trustDir: dir,
      warn: m => warnings.push(m),
    });
    // Falls through to TOFU after the read failure.
    expect(typeof res.onFirstFingerprint).toBe('function');
    expect(warnings.join('\n')).toContain('Could not read beacon certificate');
  });
});

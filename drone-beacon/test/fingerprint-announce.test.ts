import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  announceFingerprint,
  resetFingerprintAnnounce,
} from '../src/fingerprint-announce.js';
import {
  initCoordinatorTrust,
  setBeaconApproved,
  resetCoordinatorTrust,
} from '../src/coordinator-trust.js';
import { setCoordinatorClient } from '../src/routes/context.js';
import type { CoordinatorClient } from '../src/coordinator-client.js';

const PEM =
  '-----BEGIN CERTIFICATE-----\ncoordinator\n-----END CERTIFICATE-----';

function makeFakeClient(
  confirmFingerprint: () => Promise<void>
): CoordinatorClient {
  return {
    getBaseUrl: () => 'http://coordinator:3456',
    getFetch: () => fetch as typeof fetch,
    confirmFingerprint,
  } as unknown as CoordinatorClient;
}

let configDir: string;

/** Put the beacon in the "coordinator pinned, not yet approving" state. */
async function makeTrusted(): Promise<void> {
  await writeFile(
    path.join(configDir, 'coordinator-trust.json'),
    JSON.stringify({
      coordinatorUrl: 'http://coordinator:3456',
      tlsCertPem: PEM,
    })
  );
  await initCoordinatorTrust({
    configDir,
    coordinatorUrl: 'http://coordinator:3456',
  });
}

beforeEach(async () => {
  resetCoordinatorTrust();
  resetFingerprintAnnounce();
  configDir = await mkdtemp(path.join(os.tmpdir(), 'fp-announce-'));
});

afterEach(async () => {
  setCoordinatorClient(undefined);
  resetCoordinatorTrust();
  resetFingerprintAnnounce();
  await rm(configDir, { recursive: true, force: true });
});

describe('announceFingerprint', () => {
  it('does nothing when the coordinator certificate is not pinned', () => {
    const confirmFingerprint = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(makeFakeClient(confirmFingerprint));

    announceFingerprint();

    expect(confirmFingerprint).not.toHaveBeenCalled();
  });

  it('does nothing once the beacon is approved', async () => {
    const confirmFingerprint = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(makeFakeClient(confirmFingerprint));
    await makeTrusted();
    setBeaconApproved(true);

    announceFingerprint();

    expect(confirmFingerprint).not.toHaveBeenCalled();
  });

  it('announces when the certificate is pinned and the beacon is not approved', async () => {
    const confirmFingerprint = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(makeFakeClient(confirmFingerprint));
    await makeTrusted();

    announceFingerprint();

    expect(confirmFingerprint).toHaveBeenCalledTimes(1);
  });

  it('throttles a second non-forced announce within the interval', async () => {
    const confirmFingerprint = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(makeFakeClient(confirmFingerprint));
    await makeTrusted();

    announceFingerprint();
    announceFingerprint();

    expect(confirmFingerprint).toHaveBeenCalledTimes(1);
  });

  it('honors force by bypassing the throttle', async () => {
    const confirmFingerprint = vi.fn().mockResolvedValue(undefined);
    setCoordinatorClient(makeFakeClient(confirmFingerprint));
    await makeTrusted();

    announceFingerprint();
    announceFingerprint({ force: true });

    expect(confirmFingerprint).toHaveBeenCalledTimes(2);
  });

  it('swallows a rejected announce without throwing', async () => {
    const confirmFingerprint = vi
      .fn()
      .mockRejectedValue(new Error('coordinator down'));
    setCoordinatorClient(makeFakeClient(confirmFingerprint));
    await makeTrusted();

    expect(() => announceFingerprint()).not.toThrow();
    expect(confirmFingerprint).toHaveBeenCalledTimes(1);
  });

  it('is a no-op when no coordinator client is configured', async () => {
    await makeTrusted();
    setCoordinatorClient(undefined);

    expect(() => announceFingerprint()).not.toThrow();
  });
});

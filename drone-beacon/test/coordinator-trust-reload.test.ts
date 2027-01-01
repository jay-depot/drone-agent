import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execSync } from 'node:child_process';

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

const hasOpenssl = (() => {
  try {
    execSync('openssl version', { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
})();

const PEM_A = '-----BEGIN CERTIFICATE-----\nA\n-----END CERTIFICATE-----';
const PEM_B = '-----BEGIN CERTIFICATE-----\nB\n-----END CERTIFICATE-----';

const {
  initCoordinatorTrust,
  getCoordinatorCertPem,
  reloadCoordinatorTrust,
  resetCoordinatorTrust,
} = await import('../src/coordinator-trust.js');

describe('coordinator trust reload (DEC-L)', () => {
  let configDir: string;

  beforeEach(async () => {
    resetCoordinatorTrust();
    configDir = await mkdtemp(path.join(os.tmpdir(), 'beacon-trust-reload-'));
  });

  afterEach(async () => {
    resetCoordinatorTrust();
    await rm(configDir, { recursive: true, force: true });
  });

  async function writeTrust(pem: string): Promise<void> {
    await writeFile(
      path.join(configDir, 'coordinator-trust.json'),
      JSON.stringify({
        coordinatorUrl: 'https://10.0.0.5:3456',
        tlsCertPem: pem,
      })
    );
  }

  it('re-reads the pinned certificate from a rewritten trust file', async () => {
    await writeTrust(PEM_A);
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://10.0.0.5:3456',
    });
    expect(getCoordinatorCertPem()).toBe(PEM_A);

    await writeTrust(PEM_B);
    const snapshot = await reloadCoordinatorTrust();

    expect(getCoordinatorCertPem()).toBe(PEM_B);
    expect(snapshot?.coordinatorCertPem).toBe(PEM_B);
  });

  it('re-reads the identity and the TLS identity alongside the pin', async () => {
    await writeTrust(PEM_A);
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://10.0.0.5:3456',
    });

    const first = await reloadCoordinatorTrust();
    expect(first?.identity.publicKeyHex).toMatch(/^[a-f0-9]{64}$/);
    expect(first?.tlsIdentity.certPem).toContain('BEGIN CERTIFICATE');
    expect(first?.tlsIdentity.fingerprint).toMatch(/^[a-f0-9]{64}$/);

    // A regenerated identity on disk is picked up by the next reload: reloading
    // the pin alone would have left a stale keypair behind.
    await rm(path.join(configDir, 'beacon-identity.json'), { force: true });
    const second = await reloadCoordinatorTrust();
    expect(second?.identity.publicKeyHex).not.toBe(
      first?.identity.publicKeyHex
    );
  });

  it('reports nothing when the trust state was never initialised', async () => {
    expect(await reloadCoordinatorTrust()).toBeUndefined();
  });
});

describe('beacon coordinator trust SIGHUP reload', () => {
  let configDir: string;
  const handlers = new Map<string, (...args: unknown[]) => void>();

  beforeEach(async () => {
    resetCoordinatorTrust();
    handlers.clear();
    configDir = await mkdtemp(path.join(os.tmpdir(), 'beacon-trust-hup-'));
  });

  afterEach(async () => {
    resetCoordinatorTrust();
    await rm(configDir, { recursive: true, force: true });
  });

  it.runIf(hasOpenssl)(
    'picks up a rewritten trust file on SIGHUP without a restart',
    async () => {
      const { installCoordinatorReloadSignalHandler } =
        await import('../src/index.js');

      const onSpy = vi.spyOn(process, 'on').mockImplementation(((
        event: string,
        handler: (...args: unknown[]) => void
      ) => {
        handlers.set(event, handler);
        return process;
      }) as never);

      try {
        await writeFile(
          path.join(configDir, 'coordinator-trust.json'),
          JSON.stringify({
            coordinatorUrl: 'https://10.0.0.5:3456',
            tlsCertPem: PEM_A,
          })
        );
        await initCoordinatorTrust({
          configDir,
          coordinatorUrl: 'https://10.0.0.5:3456',
        });
        expect(getCoordinatorCertPem()).toBe(PEM_A);

        installCoordinatorReloadSignalHandler();
        const onHup = handlers.get('SIGHUP');
        expect(onHup).toBeDefined();

        await writeFile(
          path.join(configDir, 'coordinator-trust.json'),
          JSON.stringify({
            coordinatorUrl: 'https://10.0.0.5:3456',
            tlsCertPem: PEM_B,
          })
        );

        onHup!();
        await vi.waitFor(
          () => {
            expect(getCoordinatorCertPem()).toBe(PEM_B);
          },
          { timeout: 5000, interval: 25 }
        );
      } finally {
        onSpy.mockRestore();
      }
    }
  );
});

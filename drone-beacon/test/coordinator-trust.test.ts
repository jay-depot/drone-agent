import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  initCoordinatorTrust,
  getCoordinatorCertPem,
  isCoordinatorTrusted,
  createApprovalHandler,
  setBeaconApproved,
  isBeaconApproved,
  isSwarmReady,
  resetCoordinatorTrust,
} from '../src/coordinator-trust.js';
import { loadCoordinatorTrust } from 'drone-swarm-common';

const PEM = '-----BEGIN CERTIFICATE-----\nabc\n-----END CERTIFICATE-----';

describe('Coordinator Trust', () => {
  let configDir: string;
  let certDir: string;

  beforeEach(async () => {
    resetCoordinatorTrust();
    configDir = await mkdtemp(
      path.join(os.tmpdir(), 'drone-beacon-coordinator-trust-')
    );
    certDir = await mkdtemp(
      path.join(os.tmpdir(), 'drone-coordinator-config-')
    );
  });

  afterEach(async () => {
    await rm(configDir, { recursive: true, force: true });
    await rm(certDir, { recursive: true, force: true });
  });

  it('starts untrusted with no pinned certificate', async () => {
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://10.0.0.5:3456',
    });
    expect(isCoordinatorTrusted()).toBe(false);
    expect(getCoordinatorCertPem()).toBeUndefined();
    expect(isSwarmReady()).toBe(false);
  });

  it('reads the pinned PEM from the shared trust file', async () => {
    await writeFile(
      path.join(configDir, 'coordinator-trust.json'),
      JSON.stringify({
        coordinatorUrl: 'https://10.0.0.5:3456',
        tlsCertPem: PEM,
      })
    );
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://10.0.0.5:3456',
    });
    expect(isCoordinatorTrusted()).toBe(true);
    expect(getCoordinatorCertPem()).toBe(PEM);
  });

  it('reads the local coordinator certificate and persists it', async () => {
    await writeFile(path.join(certDir, 'coordinator-cert.pem'), PEM);
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://127.0.0.1:3456',
      coordinatorHost: '127.0.0.1',
      coordinatorCertDir: certDir,
    });
    expect(isCoordinatorTrusted()).toBe(true);
    expect(getCoordinatorCertPem()).toBe(PEM);
    const stored = await loadCoordinatorTrust(configDir);
    expect(stored?.tlsCertPem).toBe(PEM);
  });

  it('reads the coordinator certificate for a local non-loopback address', async () => {
    await writeFile(path.join(certDir, 'coordinator-cert.pem'), PEM);
    const spy = vi.spyOn(os, 'networkInterfaces').mockReturnValue({
      eth0: [
        {
          address: '192.168.50.10',
          netmask: '255.255.255.0',
          family: 'IPv4',
          mac: '00:00:00:00:00:00',
          internal: false,
          cidr: '192.168.50.10/24',
        },
      ],
    });
    try {
      await initCoordinatorTrust({
        configDir,
        coordinatorUrl: 'https://192.168.50.10:3456',
        coordinatorHost: '192.168.50.10',
        coordinatorCertDir: certDir,
      });
    } finally {
      spy.mockRestore();
    }
    expect(isCoordinatorTrusted()).toBe(true);
    expect(getCoordinatorCertPem()).toBe(PEM);
  });

  it('does not read the coordinator certificate for a remote host', async () => {
    await writeFile(path.join(certDir, 'coordinator-cert.pem'), PEM);
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://10.0.0.5:3456',
      coordinatorHost: '10.0.0.5',
      coordinatorCertDir: certDir,
    });
    expect(isCoordinatorTrusted()).toBe(false);
    expect(getCoordinatorCertPem()).toBeUndefined();
  });

  it('does not read the coordinator certificate for a hostname', async () => {
    await writeFile(path.join(certDir, 'coordinator-cert.pem'), PEM);
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://localhost:3456',
      coordinatorHost: 'localhost',
      coordinatorCertDir: certDir,
    });
    expect(isCoordinatorTrusted()).toBe(false);
    expect(getCoordinatorCertPem()).toBeUndefined();
  });

  it('gates swarm readiness on both a pinned certificate and beacon approval', async () => {
    setBeaconApproved(true);
    expect(isSwarmReady()).toBe(false);

    await writeFile(path.join(certDir, 'coordinator-cert.pem'), PEM);
    await initCoordinatorTrust({
      configDir,
      coordinatorUrl: 'https://127.0.0.1:3456',
      coordinatorHost: '127.0.0.1',
      coordinatorCertDir: certDir,
    });
    expect(isSwarmReady()).toBe(true);
    expect(isBeaconApproved()).toBe(true);

    setBeaconApproved(false);
    expect(isSwarmReady()).toBe(false);
  });
});

describe('createApprovalHandler', () => {
  let approved: boolean;
  let setApproved: (v: boolean) => void;
  let isApproved: () => boolean;
  let onApproved: ReturnType<typeof vi.fn<() => void>>;

  beforeEach(() => {
    approved = false;
    setApproved = v => {
      approved = v;
    };
    isApproved = () => approved;
    onApproved = vi.fn<() => void>();
  });

  function handler() {
    return createApprovalHandler({ setApproved, isApproved, onApproved });
  }

  it('pulls once when approval lands, so the gate opening and the data landing are one event', () => {
    const set = handler();
    expect(onApproved).not.toHaveBeenCalled();

    set(true);

    expect(approved).toBe(true);
    expect(onApproved).toHaveBeenCalledTimes(1);
  });

  it('does not pull on a rejection', () => {
    const set = handler();
    set(false);
    expect(approved).toBe(false);
    expect(onApproved).not.toHaveBeenCalled();
  });

  it('does not re-pull when approval is re-asserted, so a poller cannot restart the sync each tick', () => {
    const set = handler();
    set(true);
    set(true);
    set(true);
    expect(onApproved).toHaveBeenCalledTimes(1);
  });

  it('pulls again only after approval has been lost and regained', () => {
    const set = handler();
    set(true);
    set(false);
    set(true);
    expect(onApproved).toHaveBeenCalledTimes(2);
  });
});

import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  buildRedemptionSignaturePayload,
  buildTokenSignaturePayload,
  generateBurnKey,
  signBeaconPayload,
  type PreApprovalToken,
} from '../src/pre-approval.js';
import { loadCoordinatorTrust } from '../src/coordinator-trust.js';

const captured: {
  urls: string[];
  bodies: unknown[];
  certPem: string | undefined;
  failOn: string | null;
  redeemResponse?: Record<string, unknown>;
} = { urls: [], bodies: [], certPem: undefined, failOn: null };

vi.mock('../src/coordinator-fetch.js', () => ({
  createCoordinatorFetch: (
    _baseUrl: string,
    expectedCoordinatorCertPem?: string
  ) => {
    captured.certPem = expectedCoordinatorCertPem;
    return async (url: string, init?: RequestInit) => {
      captured.urls.push(url);
      if (init?.body) captured.bodies.push(JSON.parse(init.body as string));
      if (captured.failOn && url.includes(captured.failOn)) {
        return new Response('boom', { status: 503 });
      }
      return new Response(
        JSON.stringify(captured.redeemResponse ?? { status: 'approved' }),
        { status: 200 }
      );
    };
  },
}));

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { redeemPreApprovalToken } =
  await import('../src/pre-approval-redeem.js');

const execFileAsync = promisify(execFile);

/** Forge a parseable (self-signed) leaf PEM for the mock issuer to return. */
async function forgeLeafPem(): Promise<string> {
  const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-redeem-leaf-'));
  const keyPath = path.join(tmpDir, 'k.pem');
  const csrPath = path.join(tmpDir, 'r.pem');
  const leafPath = path.join(tmpDir, 'leaf.pem');
  try {
    await execFileAsync('openssl', [
      'genpkey',
      '-algorithm',
      'ed25519',
      '-out',
      keyPath,
    ]);
    await execFileAsync('openssl', [
      'req',
      '-new',
      '-key',
      keyPath,
      '-subj',
      '/CN=forge',
      '-out',
      csrPath,
    ]);
    await execFileAsync('openssl', [
      'x509',
      '-req',
      '-in',
      csrPath,
      '-signkey',
      keyPath,
      '-out',
      leafPath,
    ]);
    return await readFile(leafPath, 'utf-8');
  } finally {
    await rm(tmpDir, { recursive: true, force: true });
  }
}

describe('redeemPreApprovalToken', () => {
  let dataDir: string;
  let tokenPath: string;
  let token: PreApprovalToken;

  beforeEach(async () => {
    captured.urls = [];
    captured.bodies = [];
    captured.certPem = undefined;
    captured.failOn = null;
    captured.redeemResponse = undefined;
    dataDir = await mkdtemp(path.join(os.tmpdir(), 'drone-redeem-'));
    const coordinator = generateBurnKey();
    const burn = generateBurnKey();
    const base = {
      durableId: 'durable-1',
      pubKey: coordinator.publicKey,
      tlsCertPem:
        '-----BEGIN CERTIFICATE-----\ncoordpem\n-----END CERTIFICATE-----',
      burnKey: burn.privateKeyPem,
    };
    token = {
      ...base,
      sig: signBeaconPayload(
        coordinator.privateKeyPem,
        buildTokenSignaturePayload(base)
      ),
    };
    tokenPath = path.join(dataDir, 'token.json');
    const { writeFile } = await import('node:fs/promises');
    await writeFile(tokenPath, JSON.stringify(token));
  });

  afterEach(async () => {
    await rm(dataDir, { recursive: true, force: true });
  });

  it('registers, redeems, and writes the trust file', async () => {
    await redeemPreApprovalToken({
      coordinatorUrl: 'https://10.0.0.5:3456',
      dataDir,
      id: 'node-1',
      name: 'Node One',
      tokenPath,
    });
    expect(captured.certPem).toBe(token.tlsCertPem);
    expect(captured.urls).toHaveLength(2);
    expect(captured.urls[0]).toContain('/api/beacons');
    expect(captured.urls[1]).toContain('/api/beacons/trust/redeem');
    const redeemBody = captured.bodies[1] as Record<string, string>;
    expect(redeemBody.durableId).toBe('durable-1');
    expect(redeemBody.pubKey).toBe(token.pubKey);
    expect(
      buildRedemptionSignaturePayload({
        durableId: 'durable-1',
        clientKey: redeemBody.clientKey,
        pubKey: token.pubKey,
      })
    ).toBeTruthy();
    const trust = await loadCoordinatorTrust(dataDir);
    expect(trust).toEqual({
      coordinatorUrl: 'https://10.0.0.5:3456',
      tlsCertPem: token.tlsCertPem,
    });
  });

  it('throws before any network call when the token signature is invalid', async () => {
    const { writeFile } = await import('node:fs/promises');
    await writeFile(
      tokenPath,
      JSON.stringify({ ...token, tlsCertPem: 'tampered' })
    );
    await expect(
      redeemPreApprovalToken({
        coordinatorUrl: 'https://10.0.0.5:3456',
        dataDir,
        id: 'node-1',
        name: 'Node One',
        tokenPath,
      })
    ).rejects.toThrow('Pre-approval token signature is invalid');
    expect(captured.urls).toHaveLength(0);
  });

  it('throws when registration fails', async () => {
    captured.failOn = '/api/beacons';
    await expect(
      redeemPreApprovalToken({
        coordinatorUrl: 'https://10.0.0.5:3456',
        dataDir,
        id: 'node-1',
        name: 'Node One',
        tokenPath,
      })
    ).rejects.toThrow(/Registration failed/);
  });

  it('throws when redemption fails', async () => {
    captured.failOn = '/api/beacons/trust/redeem';
    await expect(
      redeemPreApprovalToken({
        coordinatorUrl: 'https://10.0.0.5:3456',
        dataDir,
        id: 'node-1',
        name: 'Node One',
        tokenPath,
      })
    ).rejects.toThrow(/Redemption failed/);
  });

  it('offers a CSR and captures the issued client cert to the cache', async () => {
    const leafPem = await forgeLeafPem();
    captured.redeemResponse = { status: 'approved', certPem: leafPem };
    await redeemPreApprovalToken({
      coordinatorUrl: 'https://10.0.0.5:3456',
      dataDir,
      id: 'node-1',
      name: 'Node One',
      tokenPath,
    });
    const redeemBody = captured.bodies[1] as Record<string, string>;
    expect(redeemBody.csrPem).toContain('CERTIFICATE REQUEST');
    const raw = await readFile(
      path.join(dataDir, 'node-client-cert.pem'),
      'utf-8'
    );
    expect(raw).toContain('BEGIN CERTIFICATE');
    expect(raw).toContain('BEGIN PRIVATE KEY');
  });

  it('does not write the trust file when redemption fails', async () => {
    captured.failOn = '/api/beacons/trust/redeem';
    await expect(
      redeemPreApprovalToken({
        coordinatorUrl: 'https://10.0.0.5:3456',
        dataDir,
        id: 'node-1',
        name: 'Node One',
        tokenPath,
      })
    ).rejects.toThrow();
    await expect(
      readFile(path.join(dataDir, 'coordinator-trust.json'))
    ).rejects.toThrow();
  });
});

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { setupDb, teardownDb } from './setup.js';
import {
  createMtlsMiddleware,
  getClientCertFingerprint,
  getClientCertPublicKeyBase64,
  evaluateClientCertProof,
  resolveBeaconIdByFingerprint,
  resolveCertNodeId,
  resolveRequestNodeId,
} from '../src/mtls.js';
import { registerBeaconTrust, approveBeaconById } from '../src/db/index.js';

const TEST_FP =
  'aabbccddeeff00112233445566778899aabbccddeeff00112233445566778899';

function makeReq(
  url: string,
  method = 'GET',
  certFingerprint?: string,
  headers: Record<string, string> = {},
  certPublicKeyBase64?: string,
  authorized?: boolean
) {
  return {
    url,
    method,
    headers,
    socket: {
      ...(authorized !== undefined ? { authorized } : {}),
      getPeerCertificate: () =>
        certFingerprint || certPublicKeyBase64
          ? {
              ...(certFingerprint ? { fingerprint256: certFingerprint } : {}),
              ...(certPublicKeyBase64
                ? { pubkey: Buffer.from(certPublicKeyBase64, 'base64') }
                : {}),
            }
          : false,
    },
  } as unknown as FastifyRequest;
}

function makeReply(): FastifyReply & { _code(): number } {
  let code = 0;
  return {
    code: (c: number) => {
      code = c;
      return {
        send: () => {},
      };
    },
    _code: () => code,
  } as unknown as FastifyReply & { _code(): number };
}

beforeEach(async () => {
  await setupDb();
});

afterEach(async () => {
  await teardownDb();
});

describe('getClientCertFingerprint', () => {
  it('returns the normalized fingerprint when a cert is presented', () => {
    const req = makeReq('/api/personas', 'GET', 'AA:BB:CC:DD');
    expect(getClientCertFingerprint(req)).toBe('aabbccdd');
  });

  it('returns undefined when no cert is presented', () => {
    const req = makeReq('/api/personas');
    expect(getClientCertFingerprint(req)).toBeUndefined();
  });
});

describe('resolveBeaconIdByFingerprint', () => {
  it('returns the beaconId for a matching registered fingerprint', () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: 'localhost',
      port: 3457,
      publicKey: 'pubkey',
      tlsFingerprint: TEST_FP,
    });
    expect(resolveBeaconIdByFingerprint(TEST_FP)).toBe('b-mtls');
  });

  it('returns undefined for an unknown fingerprint', () => {
    expect(resolveBeaconIdByFingerprint('unknown')).toBeUndefined();
  });
});

describe('certificate public-key resolution', () => {
  const PK_A = Buffer.from('spki-der-a').toString('base64');
  const PK_B = Buffer.from('spki-der-b').toString('base64');
  const FP_B = 'bb'.repeat(32);

  function registerWithKey(
    id: string,
    publicKey: string,
    tlsFingerprint?: string
  ) {
    registerBeaconTrust({
      id,
      name: id,
      host: 'localhost',
      port: 3457,
      publicKey,
      tlsFingerprint,
    });
  }

  it('extracts the leaf public key as base64', () => {
    expect(
      getClientCertPublicKeyBase64(makeReq('/api/x', 'GET', undefined, {}, PK_A))
    ).toBe(PK_A);
    expect(getClientCertPublicKeyBase64(makeReq('/api/x'))).toBeUndefined();
  });

  it('resolves a CA cert by its registered leaf public key', () => {
    registerWithKey('beacon-a', PK_A);
    expect(
      resolveCertNodeId(makeReq('/api/x', 'GET', undefined, {}, PK_A))
    ).toBe('beacon-a');
  });

  it('falls back to the fingerprint when the pubkey is unregistered', () => {
    registerWithKey('beacon-b', PK_B, FP_B);
    expect(
      resolveCertNodeId(makeReq('/api/x', 'GET', FP_B, {}, PK_A))
    ).toBe('beacon-b');
  });

  it('returns undefined when neither pubkey nor fingerprint matches', () => {
    registerWithKey('beacon-b', PK_B, FP_B);
    expect(
      resolveCertNodeId(makeReq('/api/x', 'GET', 'deadbeef', {}, PK_A))
    ).toBeUndefined();
  });

  it('prefers the pubkey match over the fingerprint match', () => {
    registerWithKey('beacon-a', PK_A);
    registerWithKey('beacon-b', PK_B, FP_B);
    expect(
      resolveCertNodeId(makeReq('/api/x', 'GET', FP_B, {}, PK_A))
    ).toBe('beacon-a');
  });

  it('resolves a pubkey-only cert in resolveRequestNodeId and fails closed against claims', () => {
    registerWithKey('beacon-a', PK_A);
    registerWithKey('beacon-claim', PK_B);
    const req = makeReq(
      '/ws/beacon?beaconId=beacon-claim',
      'GET',
      undefined,
      { 'x-node-id': 'beacon-claim' },
      PK_A
    );
    expect(resolveRequestNodeId(req)).toBe('beacon-a');
    const unknownReq = makeReq(
      '/ws/beacon?beaconId=beacon-claim',
      'GET',
      undefined,
      { 'x-node-id': 'beacon-claim' },
      'unregistered-key'
    );
    expect(resolveRequestNodeId(unknownReq)).toBeUndefined();
  });
});

describe('evaluateClientCertProof', () => {
  const PK = Buffer.from('spki-der-proof').toString('base64');
  const FP = 'cc'.repeat(32);

  it('returns none-presented without a certificate', () => {
    expect(evaluateClientCertProof(makeReq('/api/beacons', 'POST'))).toEqual({
      kind: 'none-presented',
    });
  });

  it('returns ca-issued with the leaf pubkey for an authorized cert', () => {
    expect(
      evaluateClientCertProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, true),
        FP
      )
    ).toEqual({ kind: 'ca-issued', publicKey: PK });
  });

  it('ca-issued wins even when the fingerprint claim disagrees', () => {
    expect(
      evaluateClientCertProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, true),
        'stale-claim'
      )
    ).toEqual({ kind: 'ca-issued', publicKey: PK });
  });

  it('returns legacy-fingerprint when the presented cert matches the claim', () => {
    expect(
      evaluateClientCertProof(makeReq('/api/beacons', 'POST', FP), FP)
    ).toEqual({ kind: 'legacy-fingerprint' });
  });

  it('returns mismatch when a cert is presented but proves nothing', () => {
    expect(
      evaluateClientCertProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, false),
        'other-claim'
      )
    ).toEqual({ kind: 'mismatch' });
    expect(
      evaluateClientCertProof(makeReq('/api/beacons', 'POST', FP))
    ).toEqual({ kind: 'mismatch' });
  });
});

describe('resolveRequestNodeId', () => {
  function registerLocal(id: string, tlsFingerprint?: string) {
    registerBeaconTrust(
      {
        id,
        name: id,
        host: 'localhost',
        port: 3457,
        publicKey: `key-${id}`,
        tlsFingerprint,
      },
      { socketIsLocal: true }
    );
  }

  it('resolves a registered certificate by fingerprint', () => {
    registerLocal('b-cert', TEST_FP);
    expect(resolveRequestNodeId(makeReq('/ws/beacon', 'GET', TEST_FP))).toBe(
      'b-cert'
    );
  });

  it('lets the certificate win when a claim disagrees', () => {
    registerLocal('b-cert', TEST_FP);
    registerLocal('b-claim');
    const req = makeReq('/ws/beacon?beaconId=b-claim', 'GET', TEST_FP, {
      'x-node-id': 'b-claim',
    });
    expect(resolveRequestNodeId(req)).toBe('b-cert');
  });

  it('fails closed when a certificate does not resolve, ignoring a claim', () => {
    registerLocal('b-claim');
    const req = makeReq('/ws/beacon?beaconId=b-claim', 'GET', 'deadbeef', {
      'x-node-id': 'b-claim',
    });
    expect(resolveRequestNodeId(req)).toBeUndefined();
  });

  it('uses a valid x-node-id header when no certificate is present', () => {
    registerLocal('b-header');
    const req = makeReq('/ws/beacon', 'GET', undefined, {
      'x-node-id': 'b-header',
    });
    expect(resolveRequestNodeId(req)).toBe('b-header');
  });

  it('uses a valid beaconId query parameter when no certificate is present', () => {
    registerLocal('b-query');
    expect(resolveRequestNodeId(makeReq('/ws/beacon?beaconId=b-query'))).toBe(
      'b-query'
    );
  });

  it('returns undefined for an unknown claimed id', () => {
    expect(resolveRequestNodeId(makeReq('/ws/beacon?beaconId=nope'))).toBe(
      undefined
    );
  });

  it('returns undefined when nothing is presented', () => {
    expect(resolveRequestNodeId(makeReq('/ws/beacon'))).toBeUndefined();
  });
});

describe('createMtlsMiddleware', () => {
  it('exempts /health', async () => {
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/health'), reply);
    expect(reply._code()).toBe(0);
  });

  it('exempts POST /api/beacons (registration verified in-route)', async () => {
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/beacons', 'POST'), reply);
    expect(reply._code()).toBe(0);
  });

  it('exempts POST /api/beacons/trust/issue (certless renewal, ADR 317)', async () => {
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/beacons/trust/issue', 'POST'), reply);
    expect(reply._code()).toBe(0);
  });

  it('exempts the approval poll for a pending beacon', async () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'pubkey',
      tlsFingerprint: TEST_FP,
    });
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(
      makeReq('/api/beacons/trust/b-mtls', 'GET', TEST_FP),
      reply
    );
    expect(reply._code()).toBe(0);
  });

  it('exempts the fingerprint confirm-fingerprint announce for a pending beacon', async () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'pubkey',
      tlsFingerprint: TEST_FP,
    });
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(
      makeReq('/api/beacons/trust/b-mtls/confirm-fingerprint', 'POST', TEST_FP),
      reply
    );
    expect(reply._code()).toBe(0);
  });

  it('exempts non-API routes', async () => {
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/'), reply);
    expect(reply._code()).toBe(0);
  });

  it('blocks API requests without a client cert', async () => {
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas'), reply);
    expect(reply._code()).toBe(401);
  });

  it('blocks API requests with an unknown client cert', async () => {
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas', 'GET', 'deadbeef'), reply);
    expect(reply._code()).toBe(401);
  });

  it('allows API requests with a registered beacon cert', async () => {
    registerBeaconTrust(
      {
        id: 'b-mtls',
        name: 'MTLS Beacon',
        host: 'localhost',
        port: 3457,
        publicKey: 'pubkey',
        tlsFingerprint: TEST_FP,
      },
      { socketIsLocal: true }
    );
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas', 'GET', TEST_FP), reply);
    expect(reply._code()).toBe(0);
  });

  it('blocks API data routes for a PENDING beacon (403)', async () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'pubkey',
      tlsFingerprint: TEST_FP,
    });
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas', 'GET', TEST_FP), reply);
    expect(reply._code()).toBe(403);
  });

  it('allows API data routes for an approved beacon', async () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'pubkey',
      tlsFingerprint: TEST_FP,
      fingerprintConfirmed: true,
    });
    approveBeaconById('b-mtls');
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas', 'GET', TEST_FP), reply);
    expect(reply._code()).toBe(0);
  });

  it('allows API requests presenting a registered CA-cert public key', async () => {
    const PK = Buffer.from('spki-der-approved').toString('base64');
    registerBeaconTrust({
      id: 'b-ca',
      name: 'CA Beacon',
      host: 'localhost',
      port: 3457,
      publicKey: PK,
      fingerprintConfirmed: true,
    });
    approveBeaconById('b-ca');
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(
      makeReq('/api/personas', 'GET', undefined, {}, PK),
      reply
    );
    expect(reply._code()).toBe(0);
  });

  it('blocks API requests with an unregistered public key (401)', async () => {
    const PK = Buffer.from('spki-der-stranger').toString('base64');
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(
      makeReq('/api/personas', 'GET', undefined, {}, PK),
      reply
    );
    expect(reply._code()).toBe(401);
  });

  it('blocks API data routes for a PENDING beacon resolved by public key (403)', async () => {
    const PK = Buffer.from('spki-der-pending').toString('base64');
    registerBeaconTrust({
      id: 'b-ca-pending',
      name: 'CA Pending',
      host: '10.0.0.1',
      port: 3457,
      publicKey: PK,
    });
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(
      makeReq('/api/personas', 'GET', undefined, {}, PK),
      reply
    );
    expect(reply._code()).toBe(403);
  });
});

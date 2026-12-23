import { describe, expect, it, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { setupDb, teardownDb } from './setup.js';
import { logger } from '../src/logger.js';
import {
  createMtlsMiddleware,
  getClientCertFingerprint,
  getClientCertPublicKeyBase64,
  evaluateRegistrationProof,
  resolveCertNodeId,
  resolveRequestNodeId,
  fingerprintPublicKey,
  diagnoseCertResolution,
} from '../src/mtls.js';
import {
  registerBeaconTrust,
  approveBeaconById,
  setSessionKey,
} from '../src/db/index.js';

function makeReq(
  url: string,
  method = 'GET',
  certFingerprint?: string,
  headers: Record<string, string> = {},
  certPublicKeyBase64?: string,
  authorized?: boolean,
  certCn?: string
) {
  return {
    url,
    method,
    headers,
    socket: {
      ...(authorized !== undefined ? { authorized } : {}),
      getPeerCertificate: () =>
        certFingerprint || certPublicKeyBase64 || certCn
          ? {
              ...(certFingerprint ? { fingerprint256: certFingerprint } : {}),
              ...(certPublicKeyBase64
                ? { pubkey: Buffer.from(certPublicKeyBase64, 'base64') }
                : {}),
              ...(certCn ? { subject: { CN: certCn } } : {}),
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

describe('certificate public-key resolution', () => {
  const PK_A = Buffer.from('spki-der-a').toString('base64');
  const PK_B = Buffer.from('spki-der-b').toString('base64');
  const FP_B = 'bb'.repeat(32);

  function registerWithKey(id: string, publicKey: string) {
    registerBeaconTrust({
      id,
      name: id,
      host: 'localhost',
      port: 3457,
      publicKey,
    });
  }

  it('extracts the leaf public key as base64', () => {
    expect(
      getClientCertPublicKeyBase64(
        makeReq('/api/x', 'GET', undefined, {}, PK_A)
      )
    ).toBe(PK_A);
    expect(getClientCertPublicKeyBase64(makeReq('/api/x'))).toBeUndefined();
  });

  it('resolves a CA cert by its registered leaf public key', () => {
    registerWithKey('beacon-a', PK_A);
    expect(
      resolveCertNodeId(makeReq('/api/x', 'GET', undefined, {}, PK_A))
    ).toBe('beacon-a');
  });

  it('returns undefined when the leaf public key is unregistered', () => {
    registerWithKey('beacon-b', PK_B);
    expect(
      resolveCertNodeId(makeReq('/api/x', 'GET', undefined, {}, PK_A))
    ).toBeUndefined();
  });

  it('ignores a presented fingerprint with no resolvable public key', () => {
    registerWithKey('beacon-b', PK_B);
    expect(resolveCertNodeId(makeReq('/api/x', 'GET', FP_B))).toBeUndefined();
  });

  it('returns undefined when no certificate is presented', () => {
    expect(resolveCertNodeId(makeReq('/api/x'))).toBeUndefined();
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

  describe('session-key (CN) resolution', () => {
    const SESSION_PK = Buffer.from('spki-der-session').toString('base64');
    const OTHER_PK = Buffer.from('spki-der-other').toString('base64');

    it('resolves a CA-issued session cert whose CN names an approved node and whose key is active', () => {
      registerWithKey('session-node', PK_A);
      setSessionKey('session-node', fingerprintPublicKey(SESSION_PK));
      const req = makeReq(
        '/api/x',
        'GET',
        undefined,
        {},
        SESSION_PK,
        true,
        'session-node'
      );
      expect(resolveCertNodeId(req)).toBe('session-node');
    });

    it('returns undefined when the presented session key is not the active one (displaced)', () => {
      registerWithKey('session-node', PK_A);
      setSessionKey('session-node', fingerprintPublicKey(OTHER_PK));
      const req = makeReq(
        '/api/x',
        'GET',
        undefined,
        {},
        SESSION_PK,
        true,
        'session-node'
      );
      expect(resolveCertNodeId(req)).toBeUndefined();
    });

    it('returns undefined when the CN names an unregistered node', () => {
      setSessionKey('ghost', fingerprintPublicKey(SESSION_PK));
      const req = makeReq(
        '/api/x',
        'GET',
        undefined,
        {},
        SESSION_PK,
        true,
        'ghost'
      );
      expect(resolveCertNodeId(req)).toBeUndefined();
    });

    it('returns undefined when the cert does not chain to the CA', () => {
      registerWithKey('session-node', PK_A);
      setSessionKey('session-node', fingerprintPublicKey(SESSION_PK));
      const req = makeReq(
        '/api/x',
        'GET',
        undefined,
        {},
        SESSION_PK,
        false,
        'session-node'
      );
      expect(resolveCertNodeId(req)).toBeUndefined();
    });
  });
});

describe('evaluateRegistrationProof', () => {
  const PK = Buffer.from('spki-der-proof').toString('base64');
  const FP = 'cc'.repeat(32);

  function registerWithKey(id: string, publicKey: string) {
    registerBeaconTrust({
      id,
      name: id,
      host: 'localhost',
      port: 3457,
      publicKey,
    });
  }

  it('returns none-presented without a certificate', () => {
    expect(
      evaluateRegistrationProof(makeReq('/api/beacons', 'POST'), {
        nodeId: 'b1',
      })
    ).toEqual({ kind: 'none-presented' });
  });

  it('proves a first registration whose CA cert wraps the claimed identity key', () => {
    // No trust row exists yet, so resolution cannot help: the leaf key IS the
    // claimed identity key, which the CA only signs on request (ADR 317).
    expect(
      evaluateRegistrationProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, true),
        { nodeId: 'b1', publicKey: PK }
      )
    ).toEqual({ kind: 'proven' });
  });

  it('proves the claim when an identity cert resolves to the registered node', () => {
    registerWithKey('b1', PK);
    expect(
      evaluateRegistrationProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, true),
        { nodeId: 'b1', publicKey: 'a-different-identity-key' }
      )
    ).toEqual({ kind: 'proven' });
  });

  it('proves the claim when a SESSION cert resolves to the claimed node (ADR 333)', () => {
    // Regression: the session key is ephemeral, so its public key never
    // equals the identity key the registration body carries. The proof must
    // resolve the certificate instead of comparing public keys.
    const SESSION_PK = Buffer.from('spki-der-session-proof').toString('base64');
    registerWithKey('b1', PK);
    setSessionKey('b1', fingerprintPublicKey(SESSION_PK));
    expect(
      evaluateRegistrationProof(
        makeReq('/api/beacons', 'POST', undefined, {}, SESSION_PK, true, 'b1'),
        { nodeId: 'b1', publicKey: PK }
      )
    ).toEqual({ kind: 'proven' });
  });

  it('refuses when the certificate resolves to a different node', () => {
    registerWithKey('b2', PK);
    expect(
      evaluateRegistrationProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, true),
        { nodeId: 'b1' }
      )
    ).toEqual({ kind: 'unproven' });
  });

  it('proves by resolution when the body carries a different identity key', () => {
    // A registered node's certificate is the authority, not the body: this is
    // the session profile, where the body's publicKey is the identity key and
    // the cert's leaf key is the ephemeral session key. `registerBeaconTrust`
    // separately rejects any publicKey that disagrees with the stored row, so
    // the body still cannot rewrite an existing identity.
    registerWithKey('b1', PK);
    const OTHER = Buffer.from('spki-der-other-key').toString('base64');
    expect(
      evaluateRegistrationProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, true),
        { nodeId: 'b1', publicKey: OTHER }
      )
    ).toEqual({ kind: 'proven' });
  });

  it('treats a non-CA certificate as no certificate presented', () => {
    expect(
      evaluateRegistrationProof(
        makeReq('/api/beacons', 'POST', FP, {}, PK, false),
        { nodeId: 'b1', publicKey: PK }
      )
    ).toEqual({ kind: 'none-presented' });
  });

  it('treats a fingerprint-only cert as no certificate presented', () => {
    expect(
      evaluateRegistrationProof(
        makeReq('/api/beacons', 'POST', FP, {}, undefined),
        { nodeId: 'b1' }
      )
    ).toEqual({ kind: 'none-presented' });
  });
});

describe('resolveRequestNodeId', () => {
  function registerLocal(id: string) {
    registerBeaconTrust(
      { id, name: id, host: 'localhost', port: 3457, publicKey: `key-${id}` },
      { autoApprove: true }
    );
  }

  const PK_CERT = Buffer.from('spki-der-cert').toString('base64');

  it('resolves a registered certificate by public key', () => {
    registerBeaconTrust({
      id: 'b-cert',
      name: 'b-cert',
      host: 'localhost',
      port: 3457,
      publicKey: PK_CERT,
    });
    expect(
      resolveRequestNodeId(makeReq('/ws/beacon', 'GET', undefined, {}, PK_CERT))
    ).toBe('b-cert');
  });

  it('lets the certificate win when a claim disagrees', () => {
    registerBeaconTrust({
      id: 'b-cert',
      name: 'b-cert',
      host: 'localhost',
      port: 3457,
      publicKey: PK_CERT,
    });
    registerLocal('b-claim');
    const req = makeReq(
      '/ws/beacon?beaconId=b-claim',
      'GET',
      undefined,
      { 'x-node-id': 'b-claim' },
      PK_CERT
    );
    expect(resolveRequestNodeId(req)).toBe('b-cert');
  });

  it('fails closed when a certificate does not resolve, ignoring a claim', () => {
    registerLocal('b-claim');
    const req = makeReq(
      '/ws/beacon?beaconId=b-claim',
      'GET',
      undefined,
      { 'x-node-id': 'b-claim' },
      'unregistered-key'
    );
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
  const PK = Buffer.from('spki-der-middleware').toString('base64');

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
    });
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/beacons/trust/b-mtls', 'GET'), reply);
    expect(reply._code()).toBe(0);
  });

  it('exempts the fingerprint confirm-fingerprint announce for a pending beacon', async () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: '10.0.0.1',
      port: 3457,
      publicKey: 'pubkey',
    });
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(
      makeReq('/api/beacons/trust/b-mtls/confirm-fingerprint', 'POST'),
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
    await middleware(
      makeReq('/api/personas', 'GET', undefined, {}, 'deadbeef'),
      reply
    );
    expect(reply._code()).toBe(401);
  });

  it('allows API requests with a registered beacon cert', async () => {
    registerBeaconTrust(
      {
        id: 'b-mtls',
        name: 'MTLS Beacon',
        host: 'localhost',
        port: 3457,
        publicKey: PK,
      },
      { autoApprove: true }
    );
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas', 'GET', undefined, {}, PK), reply);
    expect(reply._code()).toBe(0);
  });

  it('blocks API data routes for a PENDING beacon (403)', async () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: '10.0.0.1',
      port: 3457,
      publicKey: PK,
    });
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas', 'GET', undefined, {}, PK), reply);
    expect(reply._code()).toBe(403);
  });

  it('allows API data routes for an approved beacon', async () => {
    registerBeaconTrust({
      id: 'b-mtls',
      name: 'MTLS Beacon',
      host: '10.0.0.1',
      port: 3457,
      publicKey: PK,
      fingerprintConfirmed: true,
    });
    approveBeaconById('b-mtls');
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(makeReq('/api/personas', 'GET', undefined, {}, PK), reply);
    expect(reply._code()).toBe(0);
  });

  it('blocks API requests with an unregistered public key (401)', async () => {
    const stranger = Buffer.from('spki-der-stranger').toString('base64');
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();
    await middleware(
      makeReq('/api/personas', 'GET', undefined, {}, stranger),
      reply
    );
    expect(reply._code()).toBe(401);
  });
});

describe('diagnoseCertResolution', () => {
  const PK = Buffer.from('spki-der-diagnose').toString('base64');
  const SESSION_PK = Buffer.from('spki-der-diagnose-session').toString(
    'base64'
  );

  it('names "no certificate presented" when the socket carries none', () => {
    const d = diagnoseCertResolution(makeReq('/api/personas', 'GET'));
    expect(d.certPresented).toBe(false);
    expect(d.authorized).toBe(false);
    expect(d.presentedFingerprint).toBeUndefined();
    expect(d.identityMatch).toBeUndefined();
  });

  it('reports an unregistered identity key: presented, not matching', () => {
    const stranger = Buffer.from('spki-der-unregistered').toString('base64');
    const d = diagnoseCertResolution(
      makeReq('/api/personas', 'GET', undefined, {}, stranger, true)
    );
    expect(d.certPresented).toBe(true);
    expect(d.authorized).toBe(true);
    expect(d.presentedFingerprint).toBe(fingerprintPublicKey(stranger));
    expect(d.identityMatch).toBeUndefined();
  });

  it('reports a displaced session key: CN registered but fingerprint differs', () => {
    registerBeaconTrust({
      id: 'diag-node',
      name: 'Diag',
      host: '10.0.0.1',
      port: 3457,
      publicKey: PK,
      fingerprintConfirmed: true,
    });
    approveBeaconById('diag-node');
    // The ACTIVE key is a different one; the presented key is not it.
    setSessionKey('diag-node', fingerprintPublicKey(SESSION_PK));
    const presented = Buffer.from('spki-der-stale').toString('base64');

    const d = diagnoseCertResolution(
      makeReq(
        '/api/personas',
        'GET',
        undefined,
        {},
        presented,
        true,
        'diag-node'
      )
    );
    expect(d.certPresented).toBe(true);
    expect(d.authorized).toBe(true);
    expect(d.commonName).toBe('diag-node');
    expect(d.commonNameRegistered).toBe(true);
    expect(d.presentedFingerprint).toBe(fingerprintPublicKey(presented));
    expect(d.activeSessionFingerprint).toBe(fingerprintPublicKey(SESSION_PK));
    // The two fingerprints differ -- which is exactly the displacement signal
    // the bare 401 used to hide.
    expect(d.presentedFingerprint).not.toBe(d.activeSessionFingerprint);
  });

  it('reports a non-CA certificate as presented-but-unauthorized', () => {
    const d = diagnoseCertResolution(
      makeReq('/api/personas', 'GET', undefined, {}, PK, false, 'ambiorix')
    );
    expect(d.certPresented).toBe(true);
    expect(d.authorized).toBe(false);
  });
});

describe('mTLS 401 emits a diagnosis (wiring proof)', () => {
  it('logs the presented fingerprint and branch failure on an unresolvable cert', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const stranger = Buffer.from('spki-der-wiring').toString('base64');
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();

    await middleware(
      makeReq('/api/config/distribution', 'GET', undefined, {}, stranger, true),
      reply
    );

    expect(reply._code()).toBe(401);
    // The bare 401 is unchanged; what is new is that the reason is logged.
    const line = warn.mock.calls.map(c => String(c[0])).join('\n');
    expect(line).toContain('/api/config/distribution');
    expect(line).toContain(fingerprintPublicKey(stranger));
    expect(line).toContain('"certPresented":true');
    warn.mockRestore();
  });

  it('logs certPresented:false when no certificate was presented', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const middleware = createMtlsMiddleware({ httpsEnabled: true });
    const reply = makeReply();

    await middleware(makeReq('/api/personas', 'GET'), reply);

    expect(reply._code()).toBe(401);
    const line = warn.mock.calls.map(c => String(c[0])).join('\n');
    expect(line).toContain('"certPresented":false');
    warn.mockRestore();
  });
});

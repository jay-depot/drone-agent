import type { FastifyRequest, FastifyReply } from 'fastify';
import crypto from 'node:crypto';
import {
  listBeaconTrust,
  getBeaconTrust,
  getBeaconTrustByPublicKey,
} from './db/index.js';
import { logger } from './logger.js';

/**
 * Extract the SHA-256 fingerprint of the client certificate presented on a
 * request's TLS socket. Returns undefined when no client cert was presented
 * (e.g. plain HTTP, or HTTPS without a client cert).
 */
export function getClientCertFingerprint(
  req: FastifyRequest
): string | undefined {
  const socket = req.socket as unknown as {
    getPeerCertificate?: () => { fingerprint256?: string } | false;
  };
  const cert = socket.getPeerCertificate?.();
  if (!cert || typeof cert === 'boolean') {
    return undefined;
  }
  const raw = cert.fingerprint256;
  if (!raw) return undefined;
  return raw.replace(/:/g, '').toLowerCase();
}

/**
 * Find a beacon trust record whose TLS fingerprint matches the presented
 * client certificate. Returns the beaconId when found.
 */
export function resolveBeaconIdByFingerprint(
  fingerprint: string
): string | undefined {
  const trustList = listBeaconTrust();
  const match = trustList.find(t => t.tlsFingerprint === fingerprint);
  return match?.beaconId;
}

/**
 * Extract the presented client certificate's leaf public key as
 * base64-encoded SPKI DER — the same form `beacon_trust.public_key` holds.
 * Returns undefined when no certificate was presented. `getPeerCertificate`
 * returns the parsed cert with `pubkey` already as a DER buffer on Node 16+;
 * the X509Certificate fallback covers mocks and exotic shapes.
 */
export function getClientCertPublicKeyBase64(
  req: FastifyRequest
): string | undefined {
  const socket = req.socket as unknown as {
    getPeerCertificate?: () => { pubkey?: unknown; raw?: Buffer } | false;
  };
  const cert = socket.getPeerCertificate?.();
  if (!cert || typeof cert === 'boolean') {
    return undefined;
  }
  try {
    if (Buffer.isBuffer(cert.pubkey)) {
      return cert.pubkey.toString('base64');
    }
    if (typeof cert.raw === 'string' || Buffer.isBuffer(cert.raw)) {
      const der = new crypto.X509Certificate(cert.raw).publicKey.export({
        type: 'spki',
        format: 'der',
      }) as Buffer;
      return der.toString('base64');
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve a node id from the presented client certificate: the leaf public
 * key is the primary identity proof (CA-issued cert wraps the node's
 * registered Ed25519 key, ADR 317); the legacy fingerprint lookup is the
 * fallback for not-yet-enrolled nodes. The legacy path cannot match a CA
 * cert — the pre-CA TLS key is RSA while the CA is Ed25519 — so the two
 * orders are not interchangeable.
 */
export function resolveCertNodeId(req: FastifyRequest): string | undefined {
  const publicKey = getClientCertPublicKeyBase64(req);
  if (publicKey) {
    const byKey = getBeaconTrustByPublicKey(publicKey);
    if (byKey) return byKey.beaconId;
  }
  const fingerprint = getClientCertFingerprint(req);
  if (!fingerprint) return undefined;
  return resolveBeaconIdByFingerprint(fingerprint);
}

/** True when the presented client certificate chains to a CA the server
 * trusts. The permissive primary server sets this from its `ca` bundle; with
 * no `ca` configured it is always false and the CA-issued proof never fires.
 */
export function isClientCertAuthorized(req: FastifyRequest): boolean {
  const socket = req.socket as unknown as { authorized?: boolean };
  return socket.authorized === true;
}

/**
 * The TLS-layer proof a presented client certificate offers, decoupled from
 * any route's policy (ADR 317). `ca-issued` means the cert chains to the
 * swarm CA and carries the leaf public key — the strong identity proof, and
 * it wins even when a stale fingerprint claim disagrees. `legacy-fingerprint`
 * means the presented fingerprint matches the caller's claim. `mismatch`
 * means a certificate was presented but proves nothing the caller claims —
 * the spoof case. `none-presented` means no certificate at all (plain HTTP or
 * a test injection), where claim-based registration proceeds unproven.
 */
export type ClientCertProof =
  | { kind: 'none-presented' }
  | { kind: 'ca-issued'; publicKey: string }
  | { kind: 'legacy-fingerprint' }
  | { kind: 'mismatch' };

export function evaluateClientCertProof(
  req: FastifyRequest,
  claimedTlsFingerprint?: string
): ClientCertProof {
  const publicKey = getClientCertPublicKeyBase64(req);
  const presentedFingerprint = getClientCertFingerprint(req);
  if (!publicKey && !presentedFingerprint) {
    return { kind: 'none-presented' };
  }
  if (publicKey && isClientCertAuthorized(req)) {
    return { kind: 'ca-issued', publicKey };
  }
  if (
    presentedFingerprint &&
    claimedTlsFingerprint &&
    presentedFingerprint ===
      claimedTlsFingerprint.replace(/:/g, '').toLowerCase()
  ) {
    return { kind: 'legacy-fingerprint' };
  }
  return { kind: 'mismatch' };
}

/**
 * Resolve the calling node id. A client certificate wins when one is presented,
 * and fails closed when it does not resolve. Without a certificate (the
 * unencrypted web port) the caller's own claim is used, from the `x-node-id`
 * header and then from a `beaconId` query parameter. The claim is trusted only
 * because the web port is bound to loopback (ADR 257).
 */
export function resolveRequestNodeId(req: FastifyRequest): string | undefined {
  if (nodeIdCache.has(req)) {
    return nodeIdCache.get(req);
  }
  const nodeId = resolveRequestNodeIdUncached(req);
  nodeIdCache.set(req, nodeId);
  return nodeId;
}

// The rate limiter and the mTLS middleware both resolve the node id on every
// request. Fastify reuses one request object across hooks (never across
// requests), so caching here makes each request resolve at most once, trust
// table scan included. Misses are cached too, deliberately.
const nodeIdCache = new WeakMap<FastifyRequest, string | undefined>();

function resolveRequestNodeIdUncached(req: FastifyRequest): string | undefined {
  if (getClientCertPublicKeyBase64(req) || getClientCertFingerprint(req)) {
    // A presented certificate wins and fails closed when it matches nothing,
    // even if a claim disagrees (ADR 257 claims are only trusted when no
    // certificate was presented).
    return resolveCertNodeId(req);
  }
  const header = req.headers['x-node-id'];
  if (typeof header === 'string' && header) {
    return getBeaconTrust(header) ? header : undefined;
  }
  const query = new URL(req.url ?? '', 'http://localhost').searchParams.get(
    'beaconId'
  );
  if (query) {
    return getBeaconTrust(query) ? query : undefined;
  }
  return undefined;
}

/**
 * Create an onRequest hook that authenticates requests to the coordinator's
 * primary API via mutual TLS. The presented client certificate's fingerprint
 * is pinned against the beacon's stored TLS fingerprint (beacon_trust).
 *
 * Exemptions:
 * - /health — health checks and the smoke test hit this without a client cert.
 * - POST /api/beacons — beacon registration is verified in-route (the beacon
 *   presents its cert and the handler checks the fingerprint matches the
 *   tlsFingerprint in the request body).
 *
 * When HTTPS is disabled the primary port is unauthenticated; a warning is
 * logged so operators know the exposure.
 */
export function createMtlsMiddleware(opts?: { httpsEnabled?: boolean }) {
  return async (req: FastifyRequest, reply: FastifyReply) => {
    // Health is always exempt (still rate-limited).
    if (req.url === '/health' || req.url.startsWith('/health')) {
      return;
    }

    // Bootstrap routes a PENDING beacon must still reach, verified in-route
    // rather than here (they need no approval status):
    // - POST /api/beacons — registration (cert-vs-claim checked in the handler)
    // - GET  /api/beacons/trust/:id — approval poll (deadlocks otherwise)
    // - POST /api/beacons/trust/:id/confirm-fingerprint — announce
    // - POST /api/beacons/trust/issue — client-cert issuance/renewal (ADR 317):
    //   identity-key signature verified in-route; must work with an expired
    //   or absent client cert or renewal would deadlock.
    if (
      (req.method === 'POST' && req.url === '/api/beacons') ||
      (req.method === 'POST' && req.url === '/api/beacons/trust/issue') ||
      (req.method === 'POST' && req.url === '/api/beacons/trust/redeem') ||
      (req.method === 'GET' &&
        req.url.startsWith('/api/beacons/trust/') &&
        req.url.endsWith('/approve') === false &&
        req.url.includes('/confirm-fingerprint') === false) ||
      (req.method === 'POST' && req.url.includes('/confirm-fingerprint'))
    ) {
      return;
    }

    // Only the primary API is mTLS-protected.
    if (!req.url.startsWith('/api')) {
      return;
    }

    if (!opts?.httpsEnabled) {
      logger.warn(
        'Primary coordinator port is running without HTTPS — mTLS is disabled and the API is unauthenticated.'
      );
      return;
    }

    const beaconId = resolveCertNodeId(req);
    if (!beaconId) {
      return reply.code(401).send({
        error: 'Unauthorized',
        message: 'A valid client certificate is required',
      });
    }

    // Approval status is enforced here: a PENDING beacon's certificate is in
    // beacon_trust (so the fingerprint resolves), but it must not reach data
    // routes until the coordinator's operator has approved it. The beacon
    // completes the bootstrap handshake on the exempt routes above.
    const trust = getBeaconTrust(beaconId);
    if (!trust || trust.status !== 'approved') {
      return reply.code(403).send({
        error: 'Unauthorized',
        message: 'Beacon is not yet approved',
      });
    }
  };
}

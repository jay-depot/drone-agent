import type { FastifyRequest, FastifyReply } from 'fastify';
import crypto from 'node:crypto';
import {
  getBeaconTrust,
  getBeaconTrustByPublicKey,
  getSessionKey,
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
 * Extract the presented client certificate's subject common name. A session
 * certificate carries `CN=<nodeId>` (ADR 333). Returns undefined when no
 * certificate was presented.
 */
export function getClientCertCommonName(
  req: FastifyRequest
): string | undefined {
  const socket = req.socket as unknown as {
    getPeerCertificate?: () => { subject?: { CN?: string } } | false;
  };
  const cert = socket.getPeerCertificate?.();
  if (!cert || typeof cert === 'boolean') return undefined;
  return cert.subject?.CN || undefined;
}

/**
 * The SHA-256 fingerprint (hex) of a base64-encoded SPKI DER public key — the
 * form both `beacon_trust.public_key` and a CA-issued certificate's leaf key
 * take. Matches the value stored in `node_session_keys`.
 */
export function fingerprintPublicKey(publicKeyBase64: string): string {
  return crypto
    .createHash('sha256')
    .update(Buffer.from(publicKeyBase64, 'base64'))
    .digest('hex');
}

/**
 * Resolve a node id from the presented client certificate. Two paths, in
 * order (ADR 317, ADR 333):
 *
 * 1. The leaf public key is the registered identity key of a node
 *    (`beacon_trust.public_key`) — the identity profile.
 * 2. The certificate chains to the CA and its CN names the node — the session
 *    profile. The presented key must be the ACTIVE session key for that
 *    identity, so a displaced key stops resolving on the next request.
 *
 * A certificate that resolves to neither path proves nothing.
 */
export function resolveCertNodeId(req: FastifyRequest): string | undefined {
  const publicKey = getClientCertPublicKeyBase64(req);
  if (publicKey) {
    const byKey = getBeaconTrustByPublicKey(publicKey);
    if (byKey) return byKey.beaconId;
  }
  if (isClientCertAuthorized(req)) {
    const cn = getClientCertCommonName(req);
    if (cn && getBeaconTrust(cn)) {
      const active = getSessionKey(cn);
      const presented = publicKey ? fingerprintPublicKey(publicKey) : undefined;
      if (active && presented && active.publicKeyFingerprint === presented) {
        return cn;
      }
    }
  }
  return undefined;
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
 * What a registration request's client certificate proves about the node it
 * claims (ADR 317, ADR 332, ADR 333).
 *
 * A certificate that chains to the swarm CA is the only identity proof, and it
 * proves the claim in either of two ways:
 *
 * 1. Its leaf key IS the identity key the request carries. This covers the
 *    first registration of a node that already holds a CA-issued identity
 *    certificate: no trust row exists yet for `resolveCertNodeId` to find, and
 *    the CA only signs a key it was asked to certify, so the match is
 *    self-proving (ADR 317, ADR 332).
 * 2. It resolves to the claimed node through `resolveCertNodeId` — the identity
 *    profile (registered leaf public key) or the session profile (CN names the
 *    node and the leaf key is its active session key). Delegation is
 *    deliberate: a session key is ephemeral and never equals the identity key
 *    in the body, so this branch cannot be a public-key comparison.
 *
 * A CA-issued certificate that satisfies neither is a spoof attempt. A
 * certificate that does not chain to the CA proves nothing and is treated as
 * absent, so a first registration still lands `pending`.
 */
export type RegistrationProof =
  { kind: 'none-presented' } | { kind: 'proven' } | { kind: 'unproven' };

export function evaluateRegistrationProof(
  req: FastifyRequest,
  claimed: { nodeId: string; publicKey?: string }
): RegistrationProof {
  const publicKey = getClientCertPublicKeyBase64(req);
  if (!publicKey || !isClientCertAuthorized(req)) {
    return { kind: 'none-presented' };
  }
  if (claimed.publicKey && publicKey === claimed.publicKey) {
    return { kind: 'proven' };
  }
  return resolveCertNodeId(req) === claimed.nodeId
    ? { kind: 'proven' }
    : { kind: 'unproven' };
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
 * Explain WHY `resolveCertNodeId` rejected a request, for the 401 log line.
 *
 * Deliberately separate from `resolveCertNodeId`: that runs on every request
 * and must stay cheap, so this is called only on the failure path. Everything
 * returned is public material (SHA-256 fingerprints and CNs) -- never a secret.
 *
 * The fields map 1:1 onto the branches `resolveCertNodeId` tries, so a logged
 * diagnosis names the branch that failed instead of just "no cert resolved".
 */
export interface CertResolutionDiagnosis {
  /** True when a certificate was presented on the socket at all. */
  certPresented: boolean;
  /** True when the presented chain validates against the CA bundle. */
  authorized: boolean;
  /** SHA-256 (hex) of the presented leaf SPKI key. */
  presentedFingerprint?: string;
  /** CN of the presented leaf. */
  commonName?: string;
  /** Node resolved by the identity profile (registered leaf public key). */
  identityMatch?: string;
  /** Stored ACTIVE session key fingerprint for the CN node, if any. */
  activeSessionFingerprint?: string;
  /** True when the CN names a node that exists in beacon_trust. */
  commonNameRegistered?: boolean;
}

export function diagnoseCertResolution(
  req: FastifyRequest
): CertResolutionDiagnosis {
  const publicKey = getClientCertPublicKeyBase64(req);
  const fingerprint = getClientCertFingerprint(req);
  const commonName = getClientCertCommonName(req);

  const diagnosis: CertResolutionDiagnosis = {
    certPresented: Boolean(publicKey || fingerprint),
    authorized: isClientCertAuthorized(req),
    presentedFingerprint: publicKey
      ? fingerprintPublicKey(publicKey)
      : undefined,
    commonName,
  };

  if (publicKey) {
    diagnosis.identityMatch = getBeaconTrustByPublicKey(publicKey)?.beaconId;
  }
  if (commonName) {
    diagnosis.commonNameRegistered = Boolean(getBeaconTrust(commonName));
    diagnosis.activeSessionFingerprint =
      getSessionKey(commonName)?.publicKeyFingerprint;
  }
  return diagnosis;
}

/**
 * Create an onRequest hook that authenticates requests to the coordinator's
 * primary API via mutual TLS. The presented client certificate must chain to
 * the swarm CA and its leaf public key must resolve to a registered node
 * (ADR 317, ADR 332).
 *
 * Exemptions:
 * - /health — health checks and the smoke test hit this without a client cert.
 * - POST /api/beacons — beacon registration is verified in-route (the beacon
 *   presents its cert and the handler checks its leaf public key matches the
 *   publicKey in the request body).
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
      // Previously this 401 carried no reason at all, so a sync that silently
      // stopped resolving its client certificate was indistinguishable from
      // "no cert presented" -- and every caller downstream gates on a soft
      // empty result, so nothing else surfaced it either. Log which of the two
      // resolution branches failed. Only public material (SHA-256
      // fingerprints, CNs) is logged, never a key.
      logger.warn(
        `401 on ${req.method} ${req.url}: client certificate did not resolve ` +
          `to a registered node: ${JSON.stringify(diagnoseCertResolution(req))}`
      );
      return reply.code(401).send({
        error: 'Unauthorized',
        message: 'A valid client certificate is required',
      });
    }

    // Approval status is enforced here: a PENDING beacon's certificate is in
    // beacon_trust (so its public key resolves), but it must not reach data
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

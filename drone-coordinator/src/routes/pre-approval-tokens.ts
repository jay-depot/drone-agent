import type { FastifyInstance } from 'fastify';
import { randomUUID } from 'node:crypto';
import {
  buildRedemptionSignaturePayload,
  buildTokenSignaturePayload,
  generateBurnKey,
  signBeaconPayload,
  verifyBeaconSignature,
  csrPublicKeyBase64,
  signCsr,
  PRE_APPROVAL_TOKEN_TTL_MS,
  type PreApprovalToken,
} from 'drone-swarm-common';
import { getSigningIdentity } from '../signing-identity.js';
import { getCoordinatorCertPem } from '../coordinator-tls.js';
import { getSwarmCa, getClientCertTtlHours } from '../ca.js';
import { publishMutationEvent } from '../ws-pubsub.js';
import * as db from '../db/index.js';

interface RedemptionBody {
  durableId?: string;
  clientKey?: string;
  pubKey?: string;
  sig?: string;
  /** Optional CSR (ADR 317): redeeming also issues a CA client cert. */
  csrPem?: string;
}

export default function preApprovalTokenRoutes(app: FastifyInstance) {
  app.post<{ Body: RedemptionBody }>(
    '/beacons/trust/redeem',
    async (request, reply) => {
      const { durableId, clientKey, pubKey, sig } = request.body ?? {};
      if (!durableId || !clientKey || !pubKey || !sig) {
        return reply.code(400).send({
          error: 'Invalid redemption request',
          code: 'INVALID_REQUEST',
        });
      }
      const token = db.getPreApprovalToken(durableId);
      if (!token) {
        return reply
          .code(404)
          .send({ error: 'Unknown token', code: 'TOKEN_NOT_FOUND' });
      }
      if (token.expiresAt < Date.now()) {
        return reply
          .code(410)
          .send({ error: 'Token expired', code: 'TOKEN_EXPIRED' });
      }
      const payload = buildRedemptionSignaturePayload({
        durableId,
        clientKey,
        pubKey,
      });
      if (!verifyBeaconSignature(token.burnPublicKey, payload, sig)) {
        return reply
          .code(400)
          .send({ error: 'Invalid signature', code: 'INVALID_SIGNATURE' });
      }
      const trust = db.getBeaconTrustByPublicKey(clientKey);
      if (!trust) {
        return reply.code(404).send({
          error: 'Client is not registered',
          code: 'CLIENT_NOT_REGISTERED',
        });
      }
      // A CSR present on the redemption must wrap the registered identity
      // key (D10): the burn-key envelope is the credential, so no second
      // signature is verified — but a CSR for some OTHER key must not mint a
      // cert. Checked before the burn so a bad CSR does not waste the token;
      // signing happens after approval below.
      let csrPem: string | undefined;
      if (request.body?.csrPem) {
        let csrPubKey: string;
        try {
          csrPubKey = await csrPublicKeyBase64(request.body.csrPem);
        } catch {
          return reply
            .code(400)
            .send({ error: 'Malformed CSR', code: 'INVALID_CSR' });
        }
        if (csrPubKey !== trust.publicKey) {
          return reply.code(400).send({
            error: 'CSR public key does not match the registered client key',
            code: 'CSR_KEY_MISMATCH',
          });
        }
        csrPem = request.body.csrPem;
      }
      if (!db.burnPreApprovalToken(durableId, trust.beaconId, Date.now())) {
        return reply
          .code(409)
          .send({ error: 'Token already used', code: 'TOKEN_ALREADY_BURNED' });
      }
      db.confirmBeaconFingerprint(trust.beaconId);
      db.approveBeaconById(trust.beaconId);
      publishMutationEvent({
        sessionId: trust.beaconId,
        eventType: 'beacon.approved',
        payload: { beaconId: trust.beaconId },
      });
      let issuance: { certPem: string; notAfter: number } | undefined;
      if (csrPem) {
        const ca = getSwarmCa();
        if (!ca) {
          return reply
            .code(500)
            .send({ error: 'Swarm CA not loaded', code: 'CA_NOT_LOADED' });
        }
        issuance = await signCsr(ca, csrPem, getClientCertTtlHours());
      }
      return reply.code(200).send({
        status: 'approved',
        beaconId: trust.beaconId,
        ...(issuance
          ? { certPem: issuance.certPem, notAfter: issuance.notAfter }
          : {}),
      });
    }
  );

  app.post('/pre-approval-tokens', async (request, reply) => {
    const identity = getSigningIdentity();
    if (!identity) {
      return reply
        .code(500)
        .send({ error: 'Coordinator signing identity is not available' });
    }
    const body = (request.body ?? {}) as { label?: string };
    const durableId = randomUUID();
    const burn = generateBurnKey();
    const issuedAt = Date.now();
    const expiresAt = issuedAt + PRE_APPROVAL_TOKEN_TTL_MS;
    const label = body.label ?? null;
    const base = {
      durableId,
      pubKey: identity.publicKey,
      tlsCertPem: getCoordinatorCertPem() ?? '',
      burnKey: burn.privateKeyPem,
    };
    const token: PreApprovalToken = {
      ...base,
      sig: signBeaconPayload(
        identity.privateKeyPem,
        buildTokenSignaturePayload(base)
      ),
    };
    db.createPreApprovalToken({
      durableId,
      burnPublicKey: burn.publicKey,
      label,
      issuedAt,
      expiresAt,
    });
    return reply.code(201).send({
      token,
      entry: {
        durableId,
        label,
        issuedAt,
        expiresAt,
        burnedAt: null,
        burnedBy: null,
      },
    });
  });

  app.get('/pre-approval-tokens', async () => {
    return db.listPreApprovalTokens().map(t => ({
      durableId: t.durableId,
      label: t.label,
      issuedAt: t.issuedAt,
      expiresAt: t.expiresAt,
      burnedAt: t.burnedAt,
      burnedBy: t.burnedBy,
    }));
  });

  app.delete<{ Params: { durableId: string } }>(
    '/pre-approval-tokens/:durableId',
    async (request, reply) => {
      const revoked = db.deletePreApprovalToken(request.params.durableId);
      if (!revoked) {
        return reply
          .code(404)
          .send({ error: 'Unknown token', code: 'TOKEN_NOT_FOUND' });
      }
      return reply.code(200).send({ revoked: true });
    }
  );
}

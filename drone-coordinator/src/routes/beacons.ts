import type { FastifyInstance } from 'fastify';
import type { FastifyReply } from 'fastify';
import { publishMutationEvent } from '../ws-pubsub.js';
import { EXTENSION_PROTOCOL_VERSION } from 'drone-core';
import { evaluateClientCertProof } from '../mtls.js';
import { buildBeaconView } from '../beacon-view.js';
import { isLocalAddress } from 'drone-swarm-common';
import { localNodeKeyMatches } from '../local-node.js';
import type {
  RegisterBeaconRequest,
  RegisterBeaconTrustRequest,
  CreateSessionRequest,
  EndSessionRequest,
  BeaconStatusResponse,
  IssueClientCertBody,
} from '../types.js';
import * as db from '../db/index.js';
import {
  verifyBeaconSignature,
  signCsr,
  csrPublicKeyBase64,
} from 'drone-swarm-common';
import {
  getSwarmCa,
  getClientCertTtlHours,
  getSessionCertTtlHours,
} from '../ca.js';
import { fingerprintPublicKey } from '../mtls.js';
import { isBeaconConnected } from '../beacon-ws.js';
import { reportSessionKeyReplacement } from '../session-displacement.js';

interface SessionIssueRequest {
  nodeId: string;
  timestamp: number;
  csrPem: string;
  sig: string;
  csrPubKey: string;
}

/**
 * Issue a session key (ADR 333). The CSR holds an ephemeral public key with
 * no trust row, so the node is resolved by `nodeId`. The request is
 * authenticated by an identity-key signature over
 * `${nodeId}:${timestamp}:${csrPem}`, verified before the CA signs. A
 * replacement for an identity already holding a session key is classified by
 * the displacement detector.
 */
async function issueSessionKey(
  req: SessionIssueRequest,
  reply: FastifyReply
): Promise<unknown> {
  const ca = getSwarmCa();
  if (!ca) {
    return reply
      .code(500)
      .send({ error: 'Swarm CA not loaded', code: 'CA_NOT_LOADED' });
  }
  const trust = db.getBeaconTrust(req.nodeId);
  if (!trust) {
    return reply.code(404).send({
      error: 'No registered node with this id',
      code: 'NODE_NOT_REGISTERED',
    });
  }
  if (trust.status !== 'approved') {
    return reply.code(403).send({
      error: 'Node is not approved yet',
      code: 'NODE_NOT_APPROVED',
    });
  }
  if (Math.abs(Date.now() - req.timestamp) > 5 * 60_000) {
    return reply.code(400).send({
      error: 'timestamp skew too large',
      code: 'STALE_REQUEST',
    });
  }
  if (
    !verifyBeaconSignature(
      trust.publicKey,
      `${req.nodeId}:${req.timestamp}:${req.csrPem}`,
      req.sig
    )
  ) {
    return reply.code(400).send({
      error: 'Invalid signature',
      code: 'INVALID_SIGNATURE',
    });
  }
  const issued = await signCsr(ca, req.csrPem, getSessionCertTtlHours());
  const fingerprint = fingerprintPublicKey(req.csrPubKey);
  const previous = db.setSessionKey(req.nodeId, fingerprint);
  if (previous && previous.publicKeyFingerprint !== fingerprint) {
    reportSessionKeyReplacement(req.nodeId, isBeaconConnected(req.nodeId));
  }
  return reply.code(201).send({
    beaconId: trust.beaconId,
    certPem: issued.certPem,
    notAfter: issued.notAfter,
  });
}

export default function beaconRoutes(app: FastifyInstance) {
  // === Beacon Routes (Legacy - for backwards compatibility) ===

  app.post<{ Body: RegisterBeaconRequest }>(
    '/beacons',
    async (request, reply) => {
      if (request.body.publicKey) {
        if (
          request.body.extension &&
          request.body.extension.protocolVersion !== EXTENSION_PROTOCOL_VERSION
        ) {
          return reply.code(400).send({
            error: `Unsupported extension protocol version: ${request.body.extension.protocolVersion}`,
          });
        }
        // Verify the presented client certificate proves the claimed TLS
        // identity (ADR 317, ADR 332). A CA-issued cert whose leaf public key
        // matches body.publicKey is the only proof. A certificate that does
        // not chain to the CA is treated as no certificate. A CA cert that
        // wraps a different key is a spoof attempt.
        const proof = evaluateClientCertProof(request);
        if (
          proof.kind === 'ca-issued' &&
          proof.publicKey !== request.body.publicKey
        ) {
          return reply.code(403).send({
            error: 'Client certificate does not prove the claimed TLS identity',
          });
        }
        const trustReq: RegisterBeaconTrustRequest = {
          id: request.body.id,
          name: request.body.name,
          host: request.body.host,
          port: request.body.port,
          publicKey: request.body.publicKey,
          fingerprintConfirmed: request.body.fingerprintConfirmed,
          extension: request.body.extension,
        };
        try {
          const autoApprove =
            isLocalAddress(request.ip) &&
            (await localNodeKeyMatches(request.body.publicKey));
          const trust = db.registerBeaconTrust(trustReq, { autoApprove });
          // Also register in the beacons table so GET /beacons returns it
          db.registerBeacon({
            id: request.body.id,
            name: request.body.name,
            host: request.body.host,
            port: trust.port ?? undefined,
            spawnRoots: request.body.spawnRoots,
            defaultSpawnRoot: request.body.defaultSpawnRoot,
          });
          const response: BeaconStatusResponse = { status: trust.status };
          return reply.code(201).send(response);
        } catch (err) {
          if (
            err instanceof Error &&
            err.message.includes('Public key mismatch')
          ) {
            return reply.code(403).send({
              error: err.message,
            });
          }
          throw err;
        }
      }
      const beacon = db.registerBeacon(request.body);
      return reply.code(201).send(beacon);
    }
  );

  // Confirm the coordinator fingerprint. Called by the beacon once it has
  // pinned the coordinator certificate. The signature binds the announce to the
  // beacon's Ed25519 identity (not proof-of-human — that is the warning copy +
  // the human checking the beacon id/name/host in the UI).
  app.post<{ Params: { id: string }; Body: unknown }>(
    '/beacons/trust/:id/confirm-fingerprint',
    async (request, reply) => {
      const trust = db.getBeaconTrust(request.params.id);
      if (!trust) {
        return reply.code(404).send({ error: 'Beacon trust not found' });
      }

      const body = (request.body ?? {}) as {
        beaconId?: string;
        timestamp?: number;
        signature?: string;
      };
      if (!body.beaconId || body.beaconId !== request.params.id) {
        return reply.code(400).send({ error: 'beaconId mismatch' });
      }
      if (typeof body.timestamp !== 'number' || !body.signature) {
        return reply
          .code(400)
          .send({ error: 'timestamp and signature required' });
      }
      // Reject stale/replayed announces.
      const skew = Math.abs(Date.now() - body.timestamp);
      if (skew > 60_000) {
        return reply.code(400).send({ error: 'timestamp skew too large' });
      }

      if (
        !verifyBeaconSignature(
          trust.publicKey,
          body.beaconId + ':' + body.timestamp,
          body.signature
        )
      ) {
        return reply.code(400).send({ error: 'invalid signature' });
      }

      db.confirmBeaconFingerprint(request.params.id);
      publishMutationEvent({
        sessionId: request.params.id,
        eventType: 'beacon.fingerprintConfirmed',
        payload: { beaconId: request.params.id },
      });
      return { success: true };
    }
  );

  app.get('/beacons', async () => {
    const beacons = db.listBeacons();
    const trustList = db.listBeaconTrust();
    return beacons.map(b => {
      const trust = trustList.find(t => t.beaconId === b.id);
      return { ...b, ...buildBeaconView(b.id, trust) };
    });
  });

  app.get<{ Params: { id: string } }>(
    '/beacons/:id',
    async (request, reply) => {
      const beacon = db.getBeacon(request.params.id);
      const trust = db.getBeaconTrust(request.params.id);
      if (!beacon && !trust) {
        return reply.code(404).send({ error: 'Beacon not found' });
      }
      return {
        ...beacon,
        ...buildBeaconView(request.params.id, trust),
        beaconId: beacon?.id ?? trust?.beaconId,
        name: beacon?.name ?? trust?.name,
        host: beacon?.host ?? trust?.host,
        port: beacon?.port ?? trust?.port,
        connectedAt: beacon?.connectedAt,
        lastHeartbeat: beacon?.lastHeartbeat,
      };
    }
  );

  // === Beacon Trust Routes ===

  app.post<{ Body: RegisterBeaconTrustRequest }>(
    '/beacons/trust',
    async (request, reply) => {
      try {
        const autoApprove =
          isLocalAddress(request.ip) &&
          (await localNodeKeyMatches(request.body.publicKey));
        const trust = db.registerBeaconTrust(request.body, { autoApprove });
        const response: BeaconStatusResponse = { status: trust.status };
        return reply.code(201).send(response);
      } catch (err) {
        if (
          err instanceof Error &&
          err.message.includes('Public key mismatch')
        ) {
          return reply.code(403).send({
            error: err.message,
          });
        }
        throw err;
      }
    }
  );

  app.get<{ Params: { id: string } }>(
    '/beacons/trust/:id',
    async (request, reply) => {
      const trust = db.getBeaconTrust(request.params.id);
      if (!trust) {
        return reply.code(404).send({ error: 'Beacon trust not found' });
      }
      const response: BeaconStatusResponse = {
        status: trust.status,
        fingerprintConfirmed: trust.fingerprintConfirmedAt !== null,
      };
      return response;
    }
  );

  app.get('/beacons/trust', async () => {
    return db.listBeaconTrust();
  });

  // === Client-Cert Issuance (ADR 317) ===
  //
  // Any node whose registered Ed25519 public key matches the CSR's public key
  // self-serves a short-lived X.509 client cert signed by the swarm CA. The
  // request must be signed by the node's identity key over
  // `${nodeId}:${timestamp}:${csrPem}` (verified BEFORE signing) so a stolen
  // CSR cannot mint certs. The route sits in the mTLS exemption list: renewal
  // must work with an expired or absent client cert (D7).
  app.post<{ Body: IssueClientCertBody }>(
    '/beacons/trust/issue',
    async (request, reply) => {
      const {
        nodeId,
        timestamp,
        csrPem,
        sig,
        profile = 'identity',
      } = request.body ?? {};
      if (!nodeId || typeof timestamp !== 'number' || !csrPem || !sig) {
        return reply.code(400).send({
          error: 'nodeId, timestamp, csrPem and sig are required',
          code: 'INVALID_REQUEST',
        });
      }
      const ca = getSwarmCa();
      if (!ca) {
        return reply
          .code(500)
          .send({ error: 'Swarm CA not loaded', code: 'CA_NOT_LOADED' });
      }
      let csrPubKey: string;
      try {
        csrPubKey = await csrPublicKeyBase64(csrPem);
      } catch {
        return reply.code(400).send({
          error: 'Malformed CSR',
          code: 'INVALID_CSR',
        });
      }
      if (profile === 'session') {
        return issueSessionKey(
          { nodeId, timestamp, csrPem, sig, csrPubKey },
          reply
        );
      }
      const trust = db.getBeaconTrustByPublicKey(csrPubKey);
      if (!trust) {
        return reply.code(404).send({
          error: 'No registered node holds this identity key',
          code: 'NODE_NOT_REGISTERED',
        });
      }
      if (trust.status !== 'approved') {
        return reply.code(403).send({
          error: 'Node is not approved yet',
          code: 'NODE_NOT_APPROVED',
        });
      }
      if (nodeId !== trust.beaconId) {
        return reply.code(403).send({
          error: 'nodeId does not match the registered node',
          code: 'NODE_ID_MISMATCH',
        });
      }
      if (Math.abs(Date.now() - timestamp) > 5 * 60_000) {
        return reply.code(400).send({
          error: 'timestamp skew too large',
          code: 'STALE_REQUEST',
        });
      }
      if (
        !verifyBeaconSignature(
          trust.publicKey,
          `${nodeId}:${timestamp}:${csrPem}`,
          sig
        )
      ) {
        return reply.code(400).send({
          error: 'Invalid signature',
          code: 'INVALID_SIGNATURE',
        });
      }
      const issued = await signCsr(ca, csrPem, getClientCertTtlHours());
      return reply.code(201).send({
        beaconId: trust.beaconId,
        certPem: issued.certPem,
        notAfter: issued.notAfter,
      });
    }
  );

  app.delete<{ Params: { id: string } }>(
    '/beacons/trust/:id',
    async (request, reply) => {
      const deleted = db.deleteBeaconTrust(request.params.id);
      if (!deleted) {
        return reply.code(404).send({ error: 'Beacon trust not found' });
      }
      return { success: true };
    }
  );

  // === Approval Routes ===
  app.post<{ Params: { id: string } }>(
    '/beacons/trust/:id/approve',
    async (request, reply) => {
      const trust = db.approveBeaconById(request.params.id);
      if (!trust) {
        const existing = db.getBeaconTrust(request.params.id);
        if (!existing) {
          return reply.code(404).send({ error: 'Beacon trust not found' });
        }
        return reply.code(409).send({
          error:
            'Beacon has not confirmed the coordinator fingerprint yet. The beacon must pin the coordinator certificate first.',
        });
      }
      publishMutationEvent({
        sessionId: trust.beaconId,
        eventType: 'beacon.approved',
        payload: { beaconId: trust.beaconId },
      });
      return { success: true, beacon: trust };
    }
  );

  app.post<{ Params: { id: string } }>(
    '/beacons/trust/:id/reject',
    async (request, reply) => {
      const success = db.rejectBeacon(request.params.id);
      if (!success) {
        return reply.code(404).send({ error: 'Beacon trust not found' });
      }
      return { success: true };
    }
  );

  // === Beacon Session Routes ===

  app.post<{ Params: { id: string }; Body: CreateSessionRequest }>(
    '/beacons/:id/sessions',
    async (request, reply) => {
      const beacon = db.getBeacon(request.params.id);
      if (!beacon) {
        return reply.code(404).send({ error: 'Beacon not found' });
      }
      const session = db.createBeaconSession(request.params.id, request.body);
      publishMutationEvent({
        sessionId: request.body.agentId,
        eventType: 'beacon.session.created',
        payload: { beaconId: request.params.id, ...request.body },
      });
      return reply.code(201).send(session);
    }
  );

  app.get<{ Params: { id: string } }>(
    '/beacons/:id/sessions',
    async (request, reply) => {
      const beacon = db.getBeacon(request.params.id);
      if (!beacon) {
        return reply.code(404).send({ error: 'Beacon not found' });
      }
      return db.listBeaconSessions(request.params.id);
    }
  );

  app.get<{ Params: { id: string; agentId: string } }>(
    '/beacons/:id/sessions/:agentId',
    async (request, reply) => {
      const session = db.getBeaconSession(
        request.params.id,
        request.params.agentId
      );
      if (!session) {
        return reply.code(404).send({ error: 'Session not found' });
      }
      return session;
    }
  );

  app.delete<{
    Params: { id: string; agentId: string };
    Body: EndSessionRequest;
  }>('/beacons/:id/sessions/:agentId', async (request, reply) => {
    const { disconnectedAt, durationMs } = request.body;
    const session = db.endBeaconSession(
      request.params.id,
      request.params.agentId,
      disconnectedAt,
      durationMs
    );
    if (!session) {
      return reply.code(404).send({ error: 'Session not found' });
    }
    publishMutationEvent({
      sessionId: request.params.agentId,
      eventType: 'beacon.session.ended',
      payload: { beaconId: request.params.id, agentId: request.params.agentId },
    });
    return session;
  });

  // === Beacon Heartbeat ===

  app.post<{ Params: { id: string } }>(
    '/beacons/:id/heartbeat',
    async (request, reply) => {
      const beacon = db.heartbeatBeacon(request.params.id);
      if (!beacon) {
        return reply.code(404).send({ error: 'Beacon not found' });
      }
      return beacon;
    }
  );
}

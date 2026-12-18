import { readFile } from 'node:fs/promises';
import { loadOrCreateIdentity } from './identity.js';
import { loadOrCreateTlsIdentity } from './tls.js';
import { createCoordinatorFetch } from './coordinator-fetch.js';
import { saveCoordinatorTrust } from './coordinator-trust.js';
import { generateCsr, writeClientCertCache } from './client-cert.js';
import { logger } from './logger.js';
import { EXTENSION_PROTOCOL_VERSION } from 'drone-core';
import {
  buildRedemptionSignaturePayload,
  signBeaconPayload,
  verifyPreApprovalToken,
  type PreApprovalToken,
} from './pre-approval.js';

export interface RedeemPreApprovalTokenOptions {
  coordinatorUrl: string;
  dataDir: string;
  id: string;
  name: string;
  tokenPath: string;
  identityFilename?: string;
  /** TLS service name prefix for the certificate files. Defaults to `node`. */
  tlsServiceName?: string;
  /**
   * Address other swarm members should use to reach this node. Defaults to
   * `127.0.0.1` (the extension-node default).
   */
  host?: string;
  /** Listen port to register, when the node serves one. */
  port?: number;
}

/**
 * Redeem a pre-approval token in a one-shot run: verify the token's
 * self-signature, register the node, redeem the token (which approves the
 * node), then persist the coordinator trust record for later runs.
 */
export async function redeemPreApprovalToken(
  opts: RedeemPreApprovalTokenOptions
): Promise<void> {
  const raw = await readFile(opts.tokenPath, 'utf8');
  const token = JSON.parse(raw) as PreApprovalToken;
  if (!verifyPreApprovalToken(token)) {
    throw new Error('Pre-approval token signature is invalid');
  }
  const identity = await loadOrCreateIdentity(
    opts.id,
    opts.dataDir,
    opts.identityFilename ?? 'node-identity.json'
  );
  const tlsIdentity = await loadOrCreateTlsIdentity(
    opts.dataDir,
    opts.tlsServiceName ?? 'node'
  );
  const cfetch = createCoordinatorFetch(
    opts.coordinatorUrl,
    token.tlsCertPem,
    tlsIdentity
  );

  const register = await cfetch(`${opts.coordinatorUrl}/api/beacons`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      id: opts.id,
      name: opts.name,
      host: opts.host ?? '127.0.0.1',
      port: opts.port,
      publicKey: identity.publicKey,
      tlsFingerprint: tlsIdentity.fingerprint,
      fingerprintConfirmed: false,
      extension: { protocolVersion: EXTENSION_PROTOCOL_VERSION },
    }),
  });
  if (!register.ok) {
    throw new Error(
      `Registration failed: ${register.status} ${await register.text()}`
    );
  }

  // ADR 317: offer a CSR so the coordinator issues a CA client cert during
  // redemption. Fail-soft: a CSR generation failure redeems without one and
  // the node keeps presenting its legacy RSA identity.
  let csrPem: string | undefined;
  try {
    csrPem = await generateCsr(opts.id, identity.privateKeyPem);
  } catch (err) {
    logger.warn(
      `CSR generation failed; redeeming without a client cert: ${err}`
    );
  }

  const redemption = {
    durableId: token.durableId,
    clientKey: identity.publicKey,
    pubKey: token.pubKey,
  };
  const redeem = await cfetch(
    `${opts.coordinatorUrl}/api/beacons/trust/redeem`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...redemption,
        sig: signBeaconPayload(
          token.burnKey,
          buildRedemptionSignaturePayload(redemption)
        ),
        ...(csrPem ? { csrPem } : {}),
      }),
    }
  );
  if (!redeem.ok) {
    throw new Error(
      `Redemption failed: ${redeem.status} ${await redeem.text()}`
    );
  }

  // Cache the CA-issued client cert when the redemption returned one; the
  // node presents it on the reverse channel until it expires (re-issuance on
  // restart, ADR 317).
  try {
    const redeemBody = (await redeem.json()) as { certPem?: string };
    if (csrPem && redeemBody.certPem) {
      await writeClientCertCache(opts.dataDir, {
        certPem: redeemBody.certPem,
        keyPem: identity.privateKeyPem,
      });
      logger.info('Client certificate captured from redemption');
    }
  } catch (err) {
    logger.warn(`Failed to cache the client certificate: ${err}`);
  }

  await saveCoordinatorTrust(opts.dataDir, {
    coordinatorUrl: opts.coordinatorUrl,
    tlsCertPem: token.tlsCertPem,
  });
}

import crypto from 'node:crypto';
import { generateCsr } from './client-cert.js';
import type { SwarmNodeIdentity } from './identity.js';

/** A CA-issued session key: the ephemeral leaf cert and its RAM-only key. */
export interface SessionKey {
  certPem: string;
  keyPem: string;
}

/**
 * Mint an ephemeral Ed25519 key pair, build a CSR with `CN=<nodeId>`, sign the
 * issuance request with the node's identity key, and return the CA-issued
 * session certificate (ADR 333). The ephemeral private key is returned in
 * memory and never touches the disk.
 *
 * The issuance request is signed over `${nodeId}:${timestamp}:${csrPem}` with
 * the identity key, which is how the coordinator authenticates the ephemeral
 * CSR (it has no trust row).
 */
export async function issueSessionKey(opts: {
  nodeId: string;
  identity: SwarmNodeIdentity;
  issue: (
    csrPem: string,
    sig: string,
    timestamp: number
  ) => Promise<{ certPem: string; notAfter: number } | undefined>;
}): Promise<SessionKey | undefined> {
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  const csrPem = await generateCsr(opts.nodeId, keyPem);
  const timestamp = Date.now();
  const sig = crypto
    .sign(
      null,
      Buffer.from(`${opts.nodeId}:${timestamp}:${csrPem}`),
      crypto.createPrivateKey(opts.identity.privateKeyPem)
    )
    .toString('base64');
  const issued = await opts.issue(csrPem, sig, timestamp);
  if (!issued) return undefined;
  return { certPem: issued.certPem, keyPem };
}

import { readFile, writeFile, mkdir, chmod, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'path';
import crypto from 'crypto';
import { logger } from './logger.js';

/** Default identity filename for beacons; extensions pass `node-identity.json`. */
export const DEFAULT_IDENTITY_FILENAME = 'beacon-identity.json';

export interface SwarmNodeIdentity {
  id: string;
  publicKey: string; // Base64-encoded
  publicKeyHex: string;
  privateKeyPem: string;
}

/** Backwards-compatible alias for {@link SwarmNodeIdentity}. */
export type BeaconIdentity = SwarmNodeIdentity;

/**
 * Generate a new Ed25519 keypair for swarm node identity.
 */
export function generateIdentity(id: string): SwarmNodeIdentity {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');

  const publicKeyDer = publicKey.export({ type: 'spki', format: 'der' });
  const publicKeyHex = crypto
    .createHash('sha256')
    .update(publicKeyDer)
    .digest('hex');
  const publicKeyBase64 = publicKeyDer.toString('base64');

  const privateKeyPem = privateKey.export({
    type: 'pkcs8',
    format: 'pem',
  }) as string;

  return {
    id,
    publicKey: publicKeyBase64,
    publicKeyHex,
    privateKeyPem,
  };
}

/**
 * Load existing identity from disk or generate new one.
 */
export async function loadOrCreateIdentity(
  id: string,
  configDir: string,
  filename: string = DEFAULT_IDENTITY_FILENAME
): Promise<SwarmNodeIdentity> {
  const identityPath = path.join(configDir, filename);

  if (existsSync(identityPath)) {
    try {
      const raw = await readFile(identityPath, 'utf-8');
      const data = JSON.parse(raw);
      if (data.id === id && data.publicKey && data.privateKeyPem) {
        const publicKeyDer = Buffer.from(data.publicKey, 'base64');
        const publicKeyHex = crypto
          .createHash('sha256')
          .update(publicKeyDer)
          .digest('hex');
        const mode = (await stat(identityPath)).mode;
        if (mode & 0o077) await chmod(identityPath, 0o600);
        logger.info(`Loaded existing identity for node: ${id}`);
        return {
          id: data.id,
          publicKey: data.publicKey,
          publicKeyHex,
          privateKeyPem: data.privateKeyPem,
        };
      }
    } catch (err) {
      logger.warn(`Failed to load identity, generating new one: ${err}`);
    }
  }

  const identity = generateIdentity(id);

  if (!existsSync(configDir)) {
    await mkdir(configDir, { recursive: true });
  }

  const dataToSave = {
    id: identity.id,
    publicKey: identity.publicKey,
    privateKeyPem: identity.privateKeyPem,
  };
  await writeFile(identityPath, JSON.stringify(dataToSave, null, 2));
  await chmod(identityPath, 0o600);
  logger.info(`Generated and saved new identity for node: ${id}`);

  return identity;
}

/**
 * Get the public key in a format suitable for signing.
 */
export function getSigningKey(identity: SwarmNodeIdentity): crypto.KeyObject {
  return crypto.createPublicKey(identity.privateKeyPem);
}

/**
 * Return the id stored in the identity file, or undefined when the file is
 * absent or unreadable. Lets a caller reuse a stable id across runs instead of
 * minting a fresh one.
 */
export async function readStoredIdentityId(
  configDir: string,
  filename: string = DEFAULT_IDENTITY_FILENAME
): Promise<string | undefined> {
  const identityPath = path.join(configDir, filename);
  if (!existsSync(identityPath)) return undefined;
  try {
    const data = JSON.parse(await readFile(identityPath, 'utf-8'));
    return typeof data.id === 'string' ? data.id : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolve a stable beacon id: an explicit id wins, else reuse the id the
 * identity file already holds, else mint a fresh one. The identity file is
 * keyed on the id, so reusing the stored id keeps the keypair stable across
 * restarts.
 */
export async function resolveBeaconId(
  explicitId: string | undefined,
  configDir: string,
  filename: string = DEFAULT_IDENTITY_FILENAME
): Promise<string> {
  return (
    explicitId ??
    (await readStoredIdentityId(configDir, filename)) ??
    `beacon-${crypto.randomUUID()}`
  );
}

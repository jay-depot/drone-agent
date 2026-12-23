import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { issueSessionKey } from '../src/session-key.js';
import { generateIdentity } from '../src/identity.js';
import { verifyBeaconSignature } from '../src/verification.js';

describe('issueSessionKey', () => {
  it('mints an ephemeral key whose PEM differs from the identity key', async () => {
    const identity = generateIdentity('node-1');
    const session = await issueSessionKey({
      nodeId: 'node-1',
      identity,
      issue: async () => ({ certPem: 'CERT', notAfter: 123 }),
    });
    expect(session).toBeDefined();
    expect(session!.certPem).toBe('CERT');
    expect(session!.keyPem).not.toBe(identity.privateKeyPem);
    expect(session!.keyPem).toContain('PRIVATE KEY');
  });

  it('signs the issuance request with the identity key', async () => {
    const identity = generateIdentity('node-1');
    let captured:
      { csrPem: string; sig: string; timestamp: number } | undefined;
    await issueSessionKey({
      nodeId: 'node-1',
      identity,
      issue: async (csrPem, sig, timestamp) => {
        captured = { csrPem, sig, timestamp };
        return { certPem: 'CERT', notAfter: 123 };
      },
    });
    expect(captured).toBeDefined();
    const payload = `node-1:${captured!.timestamp}:${captured!.csrPem}`;
    expect(
      verifyBeaconSignature(identity.publicKey, payload, captured!.sig)
    ).toBe(true);
    // A different payload must not verify (the signature is bound to the CSR).
    expect(
      verifyBeaconSignature(identity.publicKey, `${payload}x`, captured!.sig)
    ).toBe(false);
  });

  it('returns undefined when issuance fails', async () => {
    const identity = generateIdentity('node-1');
    const session = await issueSessionKey({
      nodeId: 'node-1',
      identity,
      issue: async () => undefined,
    });
    expect(session).toBeUndefined();
  });

  it('uses a fresh ephemeral key per call', async () => {
    const identity = generateIdentity('node-1');
    const keys: string[] = [];
    const issue = async () => ({ certPem: 'CERT', notAfter: 1 });
    for (let i = 0; i < 2; i++) {
      const s = await issueSessionKey({ nodeId: 'node-1', identity, issue });
      keys.push(s!.keyPem);
    }
    expect(keys[0]).not.toBe(keys[1]);
    // Sanity: each key is a real Ed25519 key.
    expect(crypto.createPrivateKey(keys[0]).asymmetricKeyType).toBe('ed25519');
  });
});

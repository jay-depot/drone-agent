import { describe, expect, it } from 'vitest';
import { generateIdentity } from '../src/identity.js';
import { csrPublicKeyBase64 } from '../src/ca.js';
import { generateCsr } from '../src/client-cert.js';

describe('generateCsr', () => {
  it('produces a CSR wrapping the identity key', async () => {
    const identity = generateIdentity('csr-node');
    const csrPem = await generateCsr('csr-node', identity.privateKeyPem);
    expect(csrPem).toContain('CERTIFICATE REQUEST');
    expect(await csrPublicKeyBase64(csrPem)).toBe(identity.publicKey);
  });

  it('rejects a nodeId with newlines', async () => {
    const identity = generateIdentity('bad');
    await expect(
      generateCsr('bad\nnode', identity.privateKeyPem)
    ).rejects.toThrow(/nodeId/);
  });
});

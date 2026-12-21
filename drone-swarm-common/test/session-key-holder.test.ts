import { describe, expect, it, vi } from 'vitest';
import { generateIdentity } from '../src/identity.js';
import { createSessionKeyHolder } from '../src/session-key-holder.js';

describe('createSessionKeyHolder', () => {
  it('issues a session key on start and installs it in the holder', async () => {
    const identity = generateIdentity('node-1');
    let issued = 0;
    const holder = createSessionKeyHolder({
      nodeId: 'node-1',
      identity,
      issue: async () => {
        issued++;
        return { certPem: 'CERT-1', notAfter: Date.now() + 3_600_000 };
      },
    });

    expect(holder.hasKey()).toBe(false);
    await holder.start();
    expect(issued).toBe(1);
    expect(holder.hasKey()).toBe(true);
    expect(holder.current.certPem).toBe('CERT-1');
    expect(holder.current.keyPem).toContain('PRIVATE KEY');
    expect(holder.current.keyPem).not.toBe(identity.privateKeyPem);
    holder.stop();
  });

  it('reissues on demand and fires onDisplaced', async () => {
    const identity = generateIdentity('node-1');
    const onDisplaced = vi.fn();
    let issued = 0;
    const holder = createSessionKeyHolder({
      nodeId: 'node-1',
      identity,
      onDisplaced,
      issue: async () => {
        issued++;
        return { certPem: `CERT-${issued}`, notAfter: Date.now() + 3_600_000 };
      },
    });
    await holder.start();
    const firstKey = holder.current.keyPem;

    await holder.reissue();
    expect(issued).toBe(2);
    expect(holder.current.certPem).toBe('CERT-2');
    expect(holder.current.keyPem).not.toBe(firstKey);
    expect(onDisplaced).toHaveBeenCalledWith({ identityId: 'node-1' });
    holder.stop();
  });

  it('a failed reissue does not fire onDisplaced and keeps the holder alive', async () => {
    const identity = generateIdentity('node-1');
    const onDisplaced = vi.fn();
    let call = 0;
    const holder = createSessionKeyHolder({
      nodeId: 'node-1',
      identity,
      onDisplaced,
      issue: async () => {
        call++;
        if (call === 1) {
          return { certPem: 'CERT-1', notAfter: Date.now() + 3_600_000 };
        }
        return undefined;
      },
    });
    await holder.start();
    await holder.reissue();
    expect(onDisplaced).not.toHaveBeenCalled();
    // The node still holds the previous key (no teardown on a failed reissue).
    expect(holder.current.certPem).toBe('CERT-1');
    expect(holder.hasKey()).toBe(true);
    holder.stop();
  });

  it('start() fails soft when the first issuance is unavailable', async () => {
    const identity = generateIdentity('node-1');
    const holder = createSessionKeyHolder({
      nodeId: 'node-1',
      identity,
      issue: async () => undefined,
    });
    await holder.start();
    expect(holder.hasKey()).toBe(false);
    expect(holder.current.certPem).toBe('');
    holder.stop();
  });

  it('stop() prevents a scheduled renewal', async () => {
    const identity = generateIdentity('node-1');
    let issued = 0;
    const holder = createSessionKeyHolder({
      nodeId: 'node-1',
      identity,
      issue: async () => {
        issued++;
        return { certPem: `CERT-${issued}`, notAfter: Date.now() + 1000 };
      },
    });
    await holder.start();
    expect(issued).toBe(1);
    holder.stop();
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(issued).toBe(1);
  });
});

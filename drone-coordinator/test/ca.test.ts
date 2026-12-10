import { describe, expect, it, beforeEach } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadOrCreateCaIdentity } from 'drone-swarm-common';
import { getSwarmCa, setSwarmCa } from '../src/ca.js';

describe('swarm CA holder', () => {
  beforeEach(() => {
    setSwarmCa(undefined as unknown as ReturnType<typeof loadOrCreateCaIdentity>);
  });

  it('round-trips the CA identity', async () => {
    expect(getSwarmCa()).toBeUndefined();
    const configDir = await mkdtemp(path.join(os.tmpdir(), 'drone-ca-holder-'));
    const ca = await loadOrCreateCaIdentity(configDir);
    setSwarmCa(ca);
    expect(getSwarmCa()).toBe(ca);
  });
});

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { DEFAULT_COORDINATOR_PORT } from 'drone-swarm-common';
import { parseArgs } from '../src/index.js';

const ENV_KEYS = ['COORDINATOR_HTTPS', 'COORDINATOR_HOST', 'COORDINATOR_PORT'];

describe('beacon coordinator defaults', () => {
  const originalArgv = process.argv;
  const originalEnv: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of ENV_KEYS) {
      originalEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    process.argv = originalArgv;
    for (const key of ENV_KEYS) {
      if (originalEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = originalEnv[key];
      }
    }
  });

  it('defaults the coordinator connection to HTTPS when nothing is set', async () => {
    process.argv = ['node', 'drone-beacon'];
    const config = await parseArgs();
    expect(config.coordinatorUseHttps).toBe(true);
  });

  it('reads COORDINATOR_HTTPS=false', async () => {
    process.env.COORDINATOR_HTTPS = 'false';
    process.argv = ['node', 'drone-beacon'];
    const config = await parseArgs();
    expect(config.coordinatorUseHttps).toBe(false);
  });

  it('lets --no-coordinator-https win over COORDINATOR_HTTPS=true', async () => {
    process.env.COORDINATOR_HTTPS = 'true';
    process.argv = ['node', 'drone-beacon', '--no-coordinator-https'];
    const config = await parseArgs();
    expect(config.coordinatorUseHttps).toBe(false);
  });

  it('defaults the coordinator port to the shared constant when a host is set', async () => {
    process.argv = [
      'node',
      'drone-beacon',
      '--coordinator-host',
      'coord.example',
    ];
    const config = await parseArgs();
    expect(config.coordinatorPort).toBe(DEFAULT_COORDINATOR_PORT);
  });
});

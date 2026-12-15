import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { GatewayConfig } from '../src/types.js';
import {
  convIdToFilename,
  filenameToConvId,
  validateConversationId,
} from '../src/config/files.js';

describe('convIdToFilename', () => {
  it('converts a room ID to a safe filename', () => {
    const result = convIdToFilename('!abc:matrix.org');
    expect(result).toContain('EXCL');
    expect(result).toContain('COLON');
    expect(result).not.toContain('!');
    expect(result).not.toContain(':');
  });

  it('converts a DM conversation ID to a safe filename', () => {
    const result = convIdToFilename('dm:@alice:matrix.org');
    expect(result).toContain('AT');
    expect(result).toContain('COLON');
    expect(result).not.toContain('@');
    expect(result).not.toContain(':');
  });

  it('converts wildcard to _default_', () => {
    const result = convIdToFilename('*');
    expect(result).toBe('_default_');
  });

  it('preserves safe characters as-is', () => {
    const result = convIdToFilename('simple-id');
    expect(result).toBe('simple-id');
  });
});

describe('filenameToConvId', () => {
  it('converts _default_ back to *', () => {
    const result = filenameToConvId('_default_');
    expect(result).toBe('*');
  });

  it('reverses encoded characters', () => {
    const encoded = convIdToFilename('!abc:matrix.org');
    const result = filenameToConvId(encoded);
    expect(result).toBe('!abc:matrix.org');
  });

  it('reverses DM conversation IDs', () => {
    const encoded = convIdToFilename('dm:@alice:matrix.org');
    const result = filenameToConvId(encoded);
    expect(result).toBe('dm:@alice:matrix.org');
  });
});

describe('validateConversationId', () => {
  it('returns null for valid IDs', () => {
    expect(validateConversationId('!abc:matrix.org')).toBeNull();
    expect(validateConversationId('dm:@alice:server')).toBeNull();
    expect(validateConversationId('*')).toBeNull();
  });

  it('returns error for empty IDs', () => {
    expect(validateConversationId('')).not.toBeNull();
    expect(validateConversationId('   ')).not.toBeNull();
  });

  it('returns error for overly long IDs', () => {
    expect(validateConversationId('a'.repeat(600))).not.toBeNull();
  });
});

describe('loadGatewayConfig spawn-backend config validation', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function writeConfig(config: Record<string, unknown>): Promise<string> {
    const configPath = path.join(tmpDir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));
    return configPath;
  }

  it('throws when the removed spawnBackend key is present', async () => {
    const configPath = await writeConfig({ spawnBackend: 'coordinator' });
    const { loadGatewayConfig } = await import('../src/config/load.js');
    await expect(loadGatewayConfig(configPath)).rejects.toThrow('spawnBackend');
  });

  it('throws when the removed gateway-level targetBeaconId key is present', async () => {
    const configPath = await writeConfig({ targetBeaconId: 'beacon-1' });
    const { loadGatewayConfig } = await import('../src/config/load.js');
    await expect(loadGatewayConfig(configPath)).rejects.toThrow(
      'targetBeaconId'
    );
  });

  it('loads a local-only gateway with no coordinatorUrl', async () => {
    const configPath = await writeConfig({});
    const { loadGatewayConfig } = await import('../src/config/load.js');
    const config = await loadGatewayConfig(configPath);
    expect(config.coordinatorUrl).toBe('');
  });

  it('accepts coordinatorUrl when present', async () => {
    const configPath = await writeConfig({
      coordinatorUrl: 'http://coordinator:8080',
    });
    const { loadGatewayConfig } = await import('../src/config/load.js');
    const config = await loadGatewayConfig(configPath);
    expect(config.coordinatorUrl).toBe('http://coordinator:8080');
  });

  it('throws when a coordinator-mode spawner has no coordinatorUrl', async () => {
    const configPath = await writeConfig({});
    const convDir = path.join(tmpDir, 'adapters', 'matrix', 'conversations');
    mkdirSync(convDir, { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'adapters', 'matrix', 'adapter.json'),
      JSON.stringify({ type: 'matrix' })
    );
    writeFileSync(
      path.join(convDir, 'room.json'),
      JSON.stringify({
        conversationId: '!room:server',
        controlSurfaces: [
          {
            type: 'persona-assignment',
            personaId: 'me',
            config: { targetBeaconId: 'beacon-9' },
          },
        ],
      })
    );
    const { loadGatewayConfig } = await import('../src/config/load.js');
    await expect(loadGatewayConfig(configPath)).rejects.toThrow(
      'coordinatorUrl'
    );
  });

  it('throws when a swarm-console surface has no coordinatorUrl', async () => {
    const configPath = await writeConfig({});
    const convDir = path.join(tmpDir, 'adapters', 'matrix', 'conversations');
    mkdirSync(convDir, { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'adapters', 'matrix', 'adapter.json'),
      JSON.stringify({ type: 'matrix' })
    );
    writeFileSync(
      path.join(convDir, 'console.json'),
      JSON.stringify({
        conversationId: '!console:server',
        controlSurfaces: [{ type: 'swarm-console' }],
      })
    );
    const { loadGatewayConfig } = await import('../src/config/load.js');
    await expect(loadGatewayConfig(configPath)).rejects.toThrow(
      'coordinatorUrl'
    );
  });

  it('accepts a coordinatorUrl with no requiring surface (silent)', async () => {
    const configPath = await writeConfig({
      coordinatorUrl: 'http://coordinator:8080',
    });
    const { loadGatewayConfig } = await import('../src/config/load.js');
    const config = await loadGatewayConfig(configPath);
    expect(config.coordinatorUrl).toBe('http://coordinator:8080');
  });

  it('throws when a spawning surface has an invalid targetBeaconId', async () => {
    const configPath = await writeConfig({
      coordinatorUrl: 'http://coordinator:8080',
    });
    const convDir = path.join(tmpDir, 'adapters', 'matrix', 'conversations');
    mkdirSync(convDir, { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'adapters', 'matrix', 'adapter.json'),
      JSON.stringify({ type: 'matrix' })
    );
    writeFileSync(
      path.join(convDir, 'bad-beacon.json'),
      JSON.stringify({
        conversationId: '!bad-beacon:server',
        controlSurfaces: [
          {
            type: 'persona-assignment',
            personaId: 'me',
            config: { targetBeaconId: 42 },
          },
        ],
      })
    );
    const { loadGatewayConfig } = await import('../src/config/load.js');
    await expect(loadGatewayConfig(configPath)).rejects.toThrow(
      'targetBeaconId'
    );
  });

  it('drops a targetBeaconId on a non-spawning surface', async () => {
    const configPath = await writeConfig({
      coordinatorUrl: 'http://coordinator:8080',
    });
    const convDir = path.join(tmpDir, 'adapters', 'matrix', 'conversations');
    mkdirSync(convDir, { recursive: true });
    writeFileSync(
      path.join(tmpDir, 'adapters', 'matrix', 'adapter.json'),
      JSON.stringify({ type: 'matrix' })
    );
    writeFileSync(
      path.join(convDir, 'console.json'),
      JSON.stringify({
        conversationId: '!console:server',
        controlSurfaces: [
          { type: 'swarm-console', config: { targetBeaconId: 'beacon-9' } },
        ],
      })
    );
    const { loadGatewayConfig } = await import('../src/config/load.js');
    const config = await loadGatewayConfig(configPath);
    const surfaces =
      config.serviceAdapters[0].conversations.get('!console:server')?.surfaces;
    expect(surfaces?.[0].config).not.toHaveProperty('targetBeaconId');
  });
});

describe('loadGatewayConfig conversation parsing', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-conv-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  function writeConversation(
    adapterId: string,
    file: string,
    data: Record<string, unknown>
  ): void {
    const convDir = path.join(tmpDir, 'adapters', adapterId, 'conversations');
    mkdirSync(convDir, { recursive: true });
    writeFileSync(path.join(convDir, file), JSON.stringify(data));
  }

  async function load(): Promise<GatewayConfig> {
    const configPath = path.join(tmpDir, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({ coordinatorUrl: 'http://coordinator:8080' })
    );
    writeFileSync(
      path.join(tmpDir, 'adapters', 'matrix', 'adapter.json'),
      JSON.stringify({ type: 'matrix' })
    );
    const { loadGatewayConfig } = await import('../src/config/load.js');
    return loadGatewayConfig(configPath);
  }

  it('parses a conversation with surfaces and no allowlist', async () => {
    writeConversation('matrix', 'room.json', {
      conversationId: '!room:server',
      controlSurfaces: [{ type: 'swarm-console' }],
    });
    const config = await load();
    const conversations = config.serviceAdapters[0].conversations;
    const conversation = conversations.get('!room:server');
    expect(conversation?.surfaces).toEqual([{ type: 'swarm-console' }]);
    expect(conversation?.allowedSenders).toBeUndefined();
  });

  it('parses a valid allowedSenders array', async () => {
    writeConversation('matrix', 'dm.json', {
      conversationId: 'dm:@me:server',
      allowedSenders: ['@me:server'],
      controlSurfaces: [{ type: 'swarm-console' }],
    });
    const config = await load();
    expect(
      config.serviceAdapters[0].conversations.get('dm:@me:server')
        ?.allowedSenders
    ).toEqual(['@me:server']);
  });

  it('ignores a non-array allowedSenders', async () => {
    writeConversation('matrix', 'dm.json', {
      conversationId: 'dm:@me:server',
      allowedSenders: '@me:server',
      controlSurfaces: [{ type: 'swarm-console' }],
    });
    const config = await load();
    expect(
      config.serviceAdapters[0].conversations.get('dm:@me:server')
        ?.allowedSenders
    ).toBeUndefined();
  });

  it('ignores an allowedSenders array with non-string entries', async () => {
    writeConversation('matrix', 'dm.json', {
      conversationId: 'dm:@me:server',
      allowedSenders: ['@me:server', 42],
      controlSurfaces: [{ type: 'swarm-console' }],
    });
    const config = await load();
    expect(
      config.serviceAdapters[0].conversations.get('dm:@me:server')
        ?.allowedSenders
    ).toBeUndefined();
  });

  it('keeps a valid absolute workingDir and expands ~ to the home directory', async () => {
    writeConversation('matrix', 'home.json', {
      conversationId: '!home:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { workingDir: '~/bots/x' },
        },
      ],
    });
    const config = await load();
    const surfaces =
      config.serviceAdapters[0].conversations.get('!home:server')?.surfaces;
    expect((surfaces?.[0].config as { workingDir?: string })?.workingDir).toBe(
      path.join(os.homedir(), 'bots/x')
    );
  });

  it('drops a relative workingDir', async () => {
    writeConversation('matrix', 'rel.json', {
      conversationId: '!rel:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { workingDir: 'bots/x' },
        },
      ],
    });
    const config = await load();
    const surfaces =
      config.serviceAdapters[0].conversations.get('!rel:server')?.surfaces;
    expect(surfaces?.[0].config).not.toHaveProperty('workingDir');
  });

  it('drops an over-length workingDir', async () => {
    writeConversation('matrix', 'long.json', {
      conversationId: '!long:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { workingDir: '/' + 'x'.repeat(4200) },
        },
      ],
    });
    const config = await load();
    const surfaces =
      config.serviceAdapters[0].conversations.get('!long:server')?.surfaces;
    expect(surfaces?.[0].config).not.toHaveProperty('workingDir');
  });

  it('drops a non-string workingDir', async () => {
    writeConversation('matrix', 'num.json', {
      conversationId: '!num:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { workingDir: 42 },
        },
      ],
    });
    const config = await load();
    const surfaces =
      config.serviceAdapters[0].conversations.get('!num:server')?.surfaces;
    expect(surfaces?.[0].config).not.toHaveProperty('workingDir');
  });

  it('keeps a valid lifecycle.idleTimeoutMs and drops a negative one', async () => {
    writeConversation('matrix', 'life.json', {
      conversationId: '!life:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { lifecycle: { idleTimeoutMs: 1000 } },
        },
      ],
    });
    writeConversation('matrix', 'life-neg.json', {
      conversationId: '!life-neg:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { lifecycle: { idleTimeoutMs: -1 } },
        },
      ],
    });
    const config = await load();
    const good = config.serviceAdapters[0].conversations.get('!life:server')
      ?.surfaces?.[0].config as { lifecycle?: { idleTimeoutMs?: number } };
    expect(good.lifecycle?.idleTimeoutMs).toBe(1000);
    const bad = config.serviceAdapters[0].conversations.get('!life-neg:server')
      ?.surfaces?.[0].config as { lifecycle?: { idleTimeoutMs?: number } };
    expect(bad.lifecycle).not.toHaveProperty('idleTimeoutMs');
  });

  it('keeps a valid surface config.batch.debounceMs (including 0) and drops an invalid one', async () => {
    writeConversation('matrix', 'batch.json', {
      conversationId: '!batch:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { batch: { debounceMs: 250 } },
        },
      ],
    });
    writeConversation('matrix', 'batch-zero.json', {
      conversationId: '!batch-zero:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { batch: { debounceMs: 0 } },
        },
      ],
    });
    writeConversation('matrix', 'batch-neg.json', {
      conversationId: '!batch-neg:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { batch: { debounceMs: -5 } },
        },
      ],
    });
    const config = await load();
    const ok = config.serviceAdapters[0].conversations.get('!batch:server')
      ?.surfaces?.[0].config as { batch?: { debounceMs?: number } };
    expect(ok.batch?.debounceMs).toBe(250);
    const zero = config.serviceAdapters[0].conversations.get(
      '!batch-zero:server'
    )?.surfaces?.[0].config as { batch?: { debounceMs?: number } };
    expect(zero.batch?.debounceMs).toBe(0);
    const neg = config.serviceAdapters[0].conversations.get('!batch-neg:server')
      ?.surfaces?.[0].config as { batch?: { debounceMs?: number } };
    expect(neg.batch).not.toHaveProperty('debounceMs');
  });

  it('keeps a valid mode and leaves an absent mode absent (default is surface-side)', async () => {
    writeConversation('matrix', 'mode-ok.json', {
      conversationId: '!mode-ok:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { mode: 'observer' },
        },
      ],
    });
    writeConversation('matrix', 'mode-absent.json', {
      conversationId: '!mode-absent:server',
      controlSurfaces: [
        { type: 'persona-assignment', personaId: 'me', config: {} },
      ],
    });
    const config = await load();
    const ok = config.serviceAdapters[0].conversations.get('!mode-ok:server')
      ?.surfaces?.[0].config as { mode?: string };
    expect(ok.mode).toBe('observer');
    const absent = config.serviceAdapters[0].conversations.get(
      '!mode-absent:server'
    )?.surfaces?.[0].config as { mode?: string };
    expect(absent).not.toHaveProperty('mode');
  });

  it('throws when a surface has an invalid mode', async () => {
    writeConversation('matrix', 'mode-bad.json', {
      conversationId: '!mode-bad:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { mode: 'Observe' },
        },
      ],
    });
    await expect(load()).rejects.toThrow('invalid mode');
  });

  it('keeps a valid catchUp.intervalMs (including 0) and drops an invalid one', async () => {
    writeConversation('matrix', 'catchup.json', {
      conversationId: '!catchup:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { mode: 'observer', catchUp: { intervalMs: 60000 } },
        },
      ],
    });
    writeConversation('matrix', 'catchup-zero.json', {
      conversationId: '!catchup-zero:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { mode: 'observer', catchUp: { intervalMs: 0 } },
        },
      ],
    });
    writeConversation('matrix', 'catchup-neg.json', {
      conversationId: '!catchup-neg:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { mode: 'observer', catchUp: { intervalMs: -1 } },
        },
      ],
    });
    const config = await load();
    const ok = config.serviceAdapters[0].conversations.get('!catchup:server')
      ?.surfaces?.[0].config as { catchUp?: { intervalMs?: number } };
    expect(ok.catchUp?.intervalMs).toBe(60000);
    const zero = config.serviceAdapters[0].conversations.get(
      '!catchup-zero:server'
    )?.surfaces?.[0].config as { catchUp?: { intervalMs?: number } };
    expect(zero.catchUp?.intervalMs).toBe(0);
    const neg = config.serviceAdapters[0].conversations.get(
      '!catchup-neg:server'
    )?.surfaces?.[0].config as { catchUp?: { intervalMs?: number } };
    expect(neg.catchUp).not.toHaveProperty('intervalMs');
  });

  it('warns about and drops a non-object catchUp', async () => {
    writeConversation('matrix', 'catchup-bad.json', {
      conversationId: '!catchup-bad:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { mode: 'observer', catchUp: 42 },
        },
      ],
    });
    const config = await load();
    const surfaces = config.serviceAdapters[0].conversations.get(
      '!catchup-bad:server'
    )?.surfaces;
    expect(surfaces?.[0].config).not.toHaveProperty('catchUp');
  });

  it('keeps a valid schedule.enabled boolean', async () => {
    writeConversation('matrix', 'sched.json', {
      conversationId: '!sched:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { schedule: { enabled: true } },
        },
      ],
    });
    const config = await load();
    const surface = config.serviceAdapters[0].conversations.get('!sched:server')
      ?.surfaces?.[0].config as { schedule?: { enabled?: boolean } };
    expect(surface.schedule?.enabled).toBe(true);
  });

  it('drops a non-boolean schedule.enabled but keeps the bag', async () => {
    writeConversation('matrix', 'sched-bad.json', {
      conversationId: '!sched-bad:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { schedule: { enabled: 'yes' } },
        },
      ],
    });
    const config = await load();
    const surface = config.serviceAdapters[0].conversations.get(
      '!sched-bad:server'
    )?.surfaces?.[0].config as { schedule?: { enabled?: boolean } };
    expect(surface.schedule).toBeDefined();
    expect(surface.schedule).not.toHaveProperty('enabled');
  });

  it('warns about and drops a non-object schedule', async () => {
    writeConversation('matrix', 'sched-nonobj.json', {
      conversationId: '!sched-nonobj:server',
      controlSurfaces: [
        {
          type: 'persona-assignment',
          personaId: 'me',
          config: { schedule: 42 },
        },
      ],
    });
    const config = await load();
    const surface = config.serviceAdapters[0].conversations.get(
      '!sched-nonobj:server'
    )?.surfaces?.[0].config;
    expect(surface).not.toHaveProperty('schedule');
  });
});

describe('loadGatewayConfig idleTimeoutMs validation', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-idle-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function writeConfig(config: Record<string, unknown>): Promise<string> {
    const configPath = path.join(tmpDir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));
    return configPath;
  }

  it('keeps a valid top-level idleTimeoutMs (including 0)', async () => {
    const configPath = await writeConfig({
      coordinatorUrl: 'http://coordinator:8080',
      idleTimeoutMs: 0,
    });
    const { loadGatewayConfig } = await import('../src/config/load.js');
    const config = await loadGatewayConfig(configPath);
    expect(config.idleTimeoutMs).toBe(0);
  });

  it('omits an invalid top-level idleTimeoutMs', async () => {
    const configPath = await writeConfig({
      coordinatorUrl: 'http://coordinator:8080',
      idleTimeoutMs: 'soon',
    });
    const { loadGatewayConfig } = await import('../src/config/load.js');
    const config = await loadGatewayConfig(configPath);
    expect(config.idleTimeoutMs).toBeUndefined();
  });
});

describe('loadGatewayConfig controlApi parsing', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-control-api-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function load(config: Record<string, unknown>): Promise<GatewayConfig> {
    const configPath = path.join(tmpDir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));
    const { loadGatewayConfig } = await import('../src/config/load.js');
    return loadGatewayConfig(configPath);
  }

  it('defaults controlApi when absent', async () => {
    const config = await load({ coordinatorUrl: 'http://coordinator:8080' });
    expect(config.controlApi).toEqual({
      enabled: false,
      host: '127.0.0.1',
      port: 8090,
    });
  });

  it('parses a valid controlApi block', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      controlApi: { enabled: true, host: 'localhost', port: 9000, token: 't' },
    });
    expect(config.controlApi).toEqual({
      enabled: true,
      host: 'localhost',
      port: 9000,
      token: 't',
    });
  });

  it('warns and defaults on a non-object controlApi', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      controlApi: 42,
    });
    expect(config.controlApi).toEqual({
      enabled: false,
      host: '127.0.0.1',
      port: 8090,
    });
  });

  it('ignores a non-boolean enabled', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      controlApi: { enabled: 'yes' },
    });
    expect(config.controlApi?.enabled).toBe(false);
  });

  it('uses the default host for an empty host', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      controlApi: { host: '  ' },
    });
    expect(config.controlApi?.host).toBe('127.0.0.1');
  });

  it('uses the default port for an out-of-range port', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      controlApi: { port: 99999 },
    });
    expect(config.controlApi?.port).toBe(8090);
  });

  it('ignores a non-string token', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      controlApi: { token: 5 },
    });
    expect(config.controlApi?.token).toBeUndefined();
  });

  it('accepts a non-loopback host but warns', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      controlApi: { enabled: true, host: '0.0.0.0' },
    });
    expect(config.controlApi?.host).toBe('0.0.0.0');
  });
});

describe('loadGatewayConfig loopGuard parsing', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-loop-guard-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function load(config: Record<string, unknown>): Promise<GatewayConfig> {
    const configPath = path.join(tmpDir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));
    const { loadGatewayConfig } = await import('../src/config/load.js');
    return loadGatewayConfig(configPath);
  }

  it('leaves loopGuard undefined when absent', async () => {
    const config = await load({ coordinatorUrl: 'http://coordinator:8080' });
    expect(config.loopGuard).toBeUndefined();
  });

  it('parses a valid loopGuard block', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      loopGuard: {
        enabled: false,
        maxConsecutiveBotTurns: 2,
        extraBotIds: ['@peer:other'],
      },
    });
    expect(config.loopGuard).toEqual({
      enabled: false,
      maxConsecutiveBotTurns: 2,
      extraBotIds: ['@peer:other'],
    });
  });

  it('ignores a non-object loopGuard', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      loopGuard: 42,
    });
    expect(config.loopGuard).toBeUndefined();
  });

  it('drops a non-positive maxConsecutiveBotTurns', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      loopGuard: { maxConsecutiveBotTurns: 0 },
    });
    expect(config.loopGuard).toEqual({});
  });

  it('drops a non-integer maxConsecutiveBotTurns', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      loopGuard: { maxConsecutiveBotTurns: 2.5 },
    });
    expect(config.loopGuard).toEqual({});
  });

  it('drops a non-array extraBotIds', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      loopGuard: { extraBotIds: '@peer:other' },
    });
    expect(config.loopGuard).toEqual({});
  });

  it('drops an extraBotIds array with non-string entries', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      loopGuard: { extraBotIds: ['@peer:other', 42] },
    });
    expect(config.loopGuard).toEqual({});
  });

  it('drops a non-boolean enabled', async () => {
    const config = await load({
      coordinatorUrl: 'http://coordinator:8080',
      loopGuard: { enabled: 'yes' },
    });
    expect(config.loopGuard).toEqual({});
  });
});

describe('loadGatewayConfig injection parsing', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-injection-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  function writeConversation(
    adapterId: string,
    file: string,
    data: Record<string, unknown>
  ): void {
    const convDir = path.join(tmpDir, 'adapters', adapterId, 'conversations');
    mkdirSync(convDir, { recursive: true });
    writeFileSync(path.join(convDir, file), JSON.stringify(data));
  }

  async function load(): Promise<GatewayConfig> {
    const configPath = path.join(tmpDir, 'config.json');
    writeFileSync(
      configPath,
      JSON.stringify({ coordinatorUrl: 'http://coordinator:8080' })
    );
    writeFileSync(
      path.join(tmpDir, 'adapters', 'matrix', 'adapter.json'),
      JSON.stringify({ type: 'matrix' })
    );
    const { loadGatewayConfig } = await import('../src/config/load.js');
    return loadGatewayConfig(configPath);
  }

  it('keeps an injection-only conversation (no surfaces)', async () => {
    writeConversation('matrix', 'inj.json', {
      conversationId: '!inj:server',
      injection: { enabled: true },
    });
    const config = await load();
    const conversation =
      config.serviceAdapters[0].conversations.get('!inj:server');
    expect(conversation?.injectionEnabled).toBe(true);
    expect(conversation?.surfaces).toEqual([]);
  });

  it('skips a conversation with neither surfaces nor injection', async () => {
    writeConversation('matrix', 'empty.json', {
      conversationId: '!empty:server',
    });
    const config = await load();
    expect(config.serviceAdapters[0].conversations.has('!empty:server')).toBe(
      false
    );
  });

  it('ignores injection on the wildcard conversation', async () => {
    writeConversation('matrix', '_default_.json', {
      conversationId: '*',
      injection: { enabled: true },
      controlSurfaces: [{ type: 'discard' }],
    });
    const config = await load();
    const wildcard = config.serviceAdapters[0].conversations.get('*');
    expect(wildcard?.injectionEnabled).toBe(false);
  });

  it('ignores a non-boolean injection.enabled', async () => {
    writeConversation('matrix', 'bad.json', {
      conversationId: '!bad:server',
      injection: { enabled: 'yes' },
      controlSurfaces: [{ type: 'discard' }],
    });
    const config = await load();
    expect(
      config.serviceAdapters[0].conversations.get('!bad:server')
        ?.injectionEnabled
    ).toBe(false);
  });
});

describe('loadGatewayConfig swarmExtension resolution', () => {
  let tmpDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-swarm-ext-test-'));
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function load(config: Record<string, unknown>): Promise<GatewayConfig> {
    const configPath = path.join(tmpDir, 'config.json');
    writeFileSync(configPath, JSON.stringify(config));
    const { loadGatewayConfig } = await import('../src/config/load.js');
    return loadGatewayConfig(configPath);
  }

  it('throws when the removed coordinatorToken key is present', async () => {
    await expect(
      load({
        coordinatorUrl: 'http://127.0.0.1:3456',
        coordinatorToken: 'secret',
      })
    ).rejects.toThrow('coordinatorToken');
  });

  it('applies defaults when swarmExtension is absent', async () => {
    const config = await load({ coordinatorUrl: 'http://127.0.0.1:3456' });
    expect(config.swarmExtension).toEqual({
      id: 'drone-gateway',
      name: 'Drone Gateway',
      dataDir: path.join(tmpDir, 'extension'),
      requestTimeoutMs: 15000,
    });
  });

  it('resolves dataDir against the config directory', async () => {
    const config = await load({
      coordinatorUrl: 'http://127.0.0.1:3456',
      swarmExtension: { dataDir: 'state/node' },
    });
    expect(config.swarmExtension?.dataDir).toBe(
      path.join(tmpDir, 'state/node')
    );
  });

  it('expands ~ in dataDir', async () => {
    const config = await load({
      coordinatorUrl: 'http://127.0.0.1:3456',
      swarmExtension: { dataDir: '~/gw-ext' },
    });
    expect(config.swarmExtension?.dataDir).toBe(
      path.join(os.homedir(), 'gw-ext')
    );
  });

  it('keeps an explicit id, name and requestTimeoutMs', async () => {
    const config = await load({
      coordinatorUrl: 'http://127.0.0.1:3456',
      swarmExtension: {
        id: 'gw-2',
        name: 'Gateway Two',
        requestTimeoutMs: 500,
      },
    });
    expect(config.swarmExtension).toMatchObject({
      id: 'gw-2',
      name: 'Gateway Two',
      requestTimeoutMs: 500,
    });
  });

  it('falls back to defaults for invalid field values', async () => {
    const config = await load({
      coordinatorUrl: 'http://127.0.0.1:3456',
      swarmExtension: { id: '', name: 42, requestTimeoutMs: -1 },
    });
    expect(config.swarmExtension).toEqual({
      id: 'drone-gateway',
      name: 'Drone Gateway',
      dataDir: path.join(tmpDir, 'extension'),
      requestTimeoutMs: 15000,
    });
  });

  it('omits swarmExtension when coordinatorUrl is absent', async () => {
    const config = await load({});
    expect(config.coordinatorUrl).toBe('');
    expect(config.swarmExtension).toBeUndefined();
  });

  it('omits swarmExtension when a block is given without coordinatorUrl', async () => {
    const config = await load({ swarmExtension: { id: 'gw-2' } });
    expect(config.swarmExtension).toBeUndefined();
  });
});

describe('parseMedia', () => {
  let tmpDir: string;
  let configPath: string;
  let adapterDir: string;

  beforeEach(() => {
    tmpDir = mkdtempSync(path.join(os.tmpdir(), 'gateway-media-test-'));
    configPath = path.join(tmpDir, 'config.json');
    writeFileSync(configPath, JSON.stringify({}));
    adapterDir = path.join(tmpDir, 'adapters', 'matrix-1');
    mkdirSync(adapterDir, { recursive: true });
  });

  afterEach(async () => {
    await rm(tmpDir, { recursive: true, force: true });
  });

  async function loadAdapterConfig(
    adapter: Record<string, unknown>
  ): Promise<Record<string, unknown>> {
    writeFileSync(
      path.join(adapterDir, 'adapter.json'),
      JSON.stringify(adapter)
    );
    const { loadGatewayConfig } = await import('../src/config/load.js');
    const config = await loadGatewayConfig(configPath);
    return config.serviceAdapters[0].config;
  }

  it('defaults media to disabled, 20MB, 20 images when absent', async () => {
    const cfg = await loadAdapterConfig({ type: 'matrix' });
    expect(cfg.media).toEqual({
      enabled: false,
      maxBytes: 20 * 1024 * 1024,
      maxImages: 20,
    });
  });

  it('parses a valid media block', async () => {
    const cfg = await loadAdapterConfig({
      type: 'matrix',
      media: { enabled: true, maxBytes: 1024, maxImages: 5 },
    });
    expect(cfg.media).toEqual({
      enabled: true,
      maxBytes: 1024,
      maxImages: 5,
    });
  });

  it('accepts maxBytes of 0 (cap disabled)', async () => {
    const cfg = await loadAdapterConfig({
      type: 'matrix',
      media: { maxBytes: 0 },
    });
    expect((cfg.media as { maxBytes: number }).maxBytes).toBe(0);
  });

  it('drops an invalid field and keeps the default', async () => {
    const cfg = await loadAdapterConfig({
      type: 'matrix',
      media: { enabled: 'yes', maxImages: 0 },
    });
    expect(cfg.media).toEqual({
      enabled: false,
      maxBytes: 20 * 1024 * 1024,
      maxImages: 20,
    });
  });

  it('defaults a non-object media block', async () => {
    const cfg = await loadAdapterConfig({ type: 'matrix', media: 42 });
    expect(cfg.media).toEqual({
      enabled: false,
      maxBytes: 20 * 1024 * 1024,
      maxImages: 20,
    });
  });
});

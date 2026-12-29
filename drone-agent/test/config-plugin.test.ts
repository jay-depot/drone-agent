import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createDefaultAgentConfig, toToolResultContent } from 'drone-core';

import { createConfigPlugin } from '../src/plugins/config/index.js';
import type { DroneConfigCapability } from '../src/plugins/config/index.js';
import { BeaconConfigInjector } from '../src/plugins/swarm/config.js';
import { deepSet } from '../src/plugins/config/helpers.js';
import { createTestEngine, silentLogger } from './helpers.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

let testHomeDir = '';

async function writeJson(filePath: string, payload: unknown): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');
}

async function setupDirs(): Promise<{
  homeDir: string;
  projectDir: string;
}> {
  const homeDir = await mkdtemp(path.join(os.tmpdir(), 'config-plugin-home-'));
  const projectDir = await mkdtemp(
    path.join(os.tmpdir(), 'config-plugin-project-')
  );
  testHomeDir = homeDir;
  vi.spyOn(os, 'homedir').mockImplementation(() => testHomeDir);
  return { homeDir, projectDir };
}

afterEach(async () => {
  if (testHomeDir) {
    await rm(testHomeDir, { recursive: true, force: true });
  }
  testHomeDir = '';
  vi.restoreAllMocks();
});

beforeEach(() => {
  testHomeDir = '';
  vi.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('config plugin', () => {
  it('is default-enabled', () => {
    expect(createConfigPlugin().metadata.defaultEnabled).toBe(true);
  });

  it('registers config.get, config.set, and config.list_layers tools', async () => {
    const engine = createTestEngine({
      plugins: [createConfigPlugin()],
      config: createDefaultAgentConfig(),
      logger: silentLogger(),
    });

    await engine.initialize();

    // Mount the tools to verify they exist
    await engine.executeTool('runtime__mount_tool', { tool: 'config__get' });
    await engine.executeTool('runtime__mount_tool', { tool: 'config__set' });
    const tools = engine.listTools();
    const toolNames = tools.map(t => t.name);
    expect(toolNames).toContain('config__get');
    expect(toolNames).toContain('config__set');
    expect(toolNames).not.toContain('config__list_layers');
  });

  it('offers DroneConfigCapability', async () => {
    const engine = createTestEngine({
      plugins: [createConfigPlugin()],
      config: createDefaultAgentConfig(),
      logger: silentLogger(),
    });

    await engine.initialize();

    const cap = engine.getCapability<DroneConfigCapability>('config');
    expect(cap).toBeDefined();
    expect(typeof cap!.getConfig).toBe('function');
    expect(typeof cap!.getLayers).toBe('function');
    expect(typeof cap!.setValue).toBe('function');
  });

  it('guards deepSet against prototype pollution path segments', () => {
    const target: Record<string, unknown> = {};
    expect(() => deepSet(target, '__proto__.polluted', true)).toThrow(
      /Unsafe config key path segment/
    );
    expect(() => deepSet(target, 'safe.__proto__', true)).toThrow(
      /Unsafe config key path segment/
    );
    expect(() => deepSet(target, 'constructor.polluted', true)).toThrow(
      /Unsafe config key path segment/
    );
    expect(() => deepSet(target, 'prototype.polluted', true)).toThrow(
      /Unsafe config key path segment/
    );
    expect(() => deepSet(target, 'safe.constructor', true)).toThrow(
      /Unsafe config key path segment/
    );
    expect(() => deepSet(target, '', true)).toThrow(
      /Invalid config key path segment/
    );
    expect(() => deepSet(target, '.', true)).toThrow(
      /Invalid config key path segment/
    );
    expect(({} as { polluted?: boolean }).polluted).toBeUndefined();
  });

  describe('config__get', () => {
    it('returns the full resolved config with provenance when no key is given', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__get', {});
      const parsed = JSON.parse(toToolResultContent(result));

      expect(parsed.ollama).toBeDefined();
      expect(parsed.ollama.host).toBe('http://127.0.0.1:11434');
      expect(parsed._provenance).toBeDefined();
      expect(parsed._provenance['ollama.host']).toBe('default');
    });

    it('returns a specific value with provenance when a key is given', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__get', {
        key: 'ollama.model',
      });
      const parsed = JSON.parse(toToolResultContent(result));

      expect(parsed.key).toBe('ollama.model');
      expect(parsed.value).toBe('llama3.1');
      expect(parsed.source).toBe('default');
    });

    it('returns project-layer provenance when a project config overrides a value', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      // Write a project-level config that overrides the model
      await writeJson(path.join(projectDir, '.drone-agent', 'config.json'), {
        ollama: { model: 'custom-model' },
      });

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__get', {
        key: 'ollama.model',
      });
      const parsed = JSON.parse(toToolResultContent(result));

      expect(parsed.value).toBe('custom-model');
      expect(parsed.source).toBe('project');
    });
  });

  describe('onLayersChanged', () => {
    function createEngine(): ReturnType<typeof createTestEngine> {
      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      return engine;
    }

    it('fires subscribers at the end of rebuild() after the shared mutation', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);
      const engine = createEngine();
      await engine.initialize();
      const cap = engine.getCapability<DroneConfigCapability>('config')!;

      const seen: string[] = [];
      cap.onLayersChanged(() => {
        // The shared config must already carry the underlay when the
        // subscriber runs (fire-after-mutate contract).
        seen.push(engine.getConfig().llm.active ?? '(unset)');
      });

      cap.registerInjector({
        id: 'beacon',
        precedence: 75,
        inject: async () => ({ llm: { active: 'underlay/model' } }),
      });
      await cap.rebuild();
      expect(seen).toEqual(['underlay/model']);

      cap.unregisterInjector('beacon');
    });

    it('unsubscribe stops the subscriber from firing', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);
      const engine = createEngine();
      await engine.initialize();
      const cap = engine.getCapability<DroneConfigCapability>('config')!;

      let calls = 0;
      const unsubscribe = cap.onLayersChanged(() => {
        calls += 1;
      });
      await cap.rebuild();
      expect(calls).toBe(1);
      unsubscribe();
      await cap.rebuild();
      expect(calls).toBe(1);
    });

    it('a throwing subscriber is non-fatal and later subscribers still run', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);
      const engine = createEngine();
      await engine.initialize();
      const cap = engine.getCapability<DroneConfigCapability>('config')!;

      let second = 0;
      cap.onLayersChanged(() => {
        throw new Error('subscriber blew up');
      });
      cap.onLayersChanged(() => {
        second += 1;
      });

      await expect(cap.rebuild()).resolves.toBeDefined();
      expect(second).toBe(1);
    });
  });

  describe('applyLive', () => {
    it('merges a partial into the shared config and fires onLayersChanged', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);
      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      await engine.initialize();
      const cap = engine.getCapability<DroneConfigCapability>('config')!;

      let fired = 0;
      cap.onLayersChanged(() => {
        fired += 1;
      });

      cap.applyLive({
        providers: {
          openrouter: {
            protocol: 'openrouter',
            apiKey: 'sk-literal',
            baseUrl: 'https://openrouter.ai/api/v1',
          },
        },
        llm: { active: 'openrouter/anthropic/claude-3.5-sonnet' },
      });

      const shared = engine.getConfig();
      expect(shared.providers['openrouter']?.apiKey).toBe('sk-literal');
      expect(shared.llm.active).toBe('openrouter/anthropic/claude-3.5-sonnet');
      expect(fired).toBe(1);
    });

    it('propagates the mcp section onto the shared config', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);
      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      await engine.initialize();
      const cap = engine.getCapability<DroneConfigCapability>('config')!;

      cap.applyLive({
        mcp: {
          servers: {
            remote: {
              transport: 'streamable_http',
              url: 'https://example.test/mcp',
            },
          },
        },
      });

      const shared = engine.getConfig();
      expect(shared.mcp.servers.remote).toEqual({
        transport: 'streamable_http',
        url: 'https://example.test/mcp',
      });
    });
  });

  describe('resolveUserConfigPath via options', () => {
    it('writes to an injected user config path (honours --config-dir)', async () => {
      const { homeDir, projectDir } = await setupDirs();
      process.chdir(projectDir);
      const injected = path.join(homeDir, 'custom', 'config.json');
      const engine = createTestEngine({
        plugins: [createConfigPlugin({ userConfigPath: injected })],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      await engine.initialize();
      const cap = engine.getCapability<DroneConfigCapability>('config')!;

      await cap.setValue('user', 'ollama.model', 'llama3.2');

      const written = JSON.parse(await readFile(injected, 'utf-8'));
      expect(written.ollama.model).toBe('llama3.2');
    });
  });

  describe('config__set', () => {
    it('writes a config value to the project scope by default', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__set', {
        key: 'ollama.model',
        value: 'llama3.2',
      });
      const parsed = JSON.parse(toToolResultContent(result));

      expect(parsed.ok).toBe(true);
      expect(parsed.scope).toBe('project');
      expect(parsed.key).toBe('ollama.model');
      expect(parsed.filePath).toContain('.drone-agent/config.json');

      // Verify the file was written
      const { readFile } = await import('node:fs/promises');
      const written = JSON.parse(await readFile(parsed.filePath, 'utf-8'));
      expect(written.ollama.model).toBe('llama3.2');
    });

    it('writes a config value to the user scope when specified', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__set', {
        scope: 'user',
        key: 'ollama.model',
        value: 'user-model',
      });
      const parsed = JSON.parse(toToolResultContent(result));

      expect(parsed.ok).toBe(true);
      expect(parsed.scope).toBe('user');
      expect(parsed.key).toBe('ollama.model');

      // Verify the file was written in the home dir
      const { readFile } = await import('node:fs/promises');
      const written = JSON.parse(await readFile(parsed.filePath, 'utf-8'));
      expect(written.ollama.model).toBe('user-model');
    });

    it('rejects unknown config keys', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      await expect(
        engine.executeTool('config__set', {
          key: 'nonexistent.setting',
          value: 'foo',
        })
      ).rejects.toThrow(/Unknown config key/);
    });

    it('accepts session.retry.* keys', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__set', {
        key: 'session.retry.maxRetries',
        value: 5,
      });
      const parsed = JSON.parse(toToolResultContent(result));
      expect(parsed.ok).toBe(true);
      expect(parsed.key).toBe('session.retry.maxRetries');
    });

    it('accepts wildcard enabledPlugins.<id> keys and writes a boolean', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__set', {
        key: 'enabledPlugins.self-improvement',
        value: true,
      });
      const parsed = JSON.parse(toToolResultContent(result));
      expect(parsed.ok).toBe(true);
      expect(parsed.key).toBe('enabledPlugins.self-improvement');

      const { readFile } = await import('node:fs/promises');
      const written = JSON.parse(await readFile(parsed.filePath, 'utf-8'));
      expect(written.enabledPlugins['self-improvement']).toBe(true);
    });

    it('rejects a bare enabledPlugins. prefix with no id', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      await expect(
        engine.executeTool('config__set', {
          key: 'enabledPlugins.',
          value: true,
        })
      ).rejects.toThrow(/Unknown config key/);
    });

    it('rejects invalid scope values', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      await expect(
        engine.executeTool('config__set', {
          scope: 'invalid',
          key: 'ollama.model',
          value: 'test',
        })
      ).rejects.toThrow(/scope must be "project" or "user"/);
    });

    it('supports nested object values', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__set', {
        key: 'ollama',
        value: { host: 'http://localhost:11435', model: 'nested-model' },
      });
      const parsed = JSON.parse(toToolResultContent(result));
      expect(parsed.ok).toBe(true);

      const { readFile } = await import('node:fs/promises');
      const written = JSON.parse(await readFile(parsed.filePath, 'utf-8'));
      expect(written.ollama.host).toBe('http://localhost:11435');
      expect(written.ollama.model).toBe('nested-model');
    });

    it('refuses project-scope writes when launched from home with no distinct project', async () => {
      const { homeDir, projectDir } = await setupDirs();
      const userConfigPath = path.join(
        testHomeDir,
        '.drone-agent',
        'config.json'
      );
      await writeJson(userConfigPath, { ollama: { model: 'user-model' } });
      const userConfigBefore = await readFile(userConfigPath, 'utf-8');

      process.chdir(homeDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      await expect(
        engine.executeTool('config__set', {
          key: 'session.contextWindowTokens',
          value: 64000,
        })
      ).rejects.toThrow(/no distinct project/);

      expect(await readFile(userConfigPath, 'utf-8')).toBe(userConfigBefore);
      process.chdir(projectDir);
    });

    it('creates the project config file for a genuine no-config project', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__set', {
        key: 'ollama.model',
        value: 'created-model',
      });
      const parsed = JSON.parse(toToolResultContent(result));

      expect(parsed.ok).toBe(true);
      expect(parsed.filePath).toBe(
        path.join(projectDir, '.drone-agent', 'config.json')
      );

      const written = JSON.parse(await readFile(parsed.filePath, 'utf-8'));
      expect(written.ollama.model).toBe('created-model');
    });
  });

  describe('config__get with showLayers', () => {
    it('includes layer info when showLayers=true', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      // Write a project-level config
      await writeJson(path.join(projectDir, '.drone-agent', 'config.json'), {
        ollama: { model: 'project-model' },
      });

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const result = await engine.executeTool('config__get', {
        showLayers: true,
      });
      const parsed = JSON.parse(toToolResultContent(result));

      expect(parsed.layers).toBeDefined();
      expect(parsed.layers.length).toBeGreaterThanOrEqual(2);

      const defaultLayer = parsed.layers.find(
        (l: { scope: string }) => l.scope === 'default'
      );
      expect(defaultLayer).toBeDefined();
      expect(defaultLayer.path).toBeNull();

      const projectLayer = parsed.layers.find(
        (l: { scope: string }) => l.scope === 'project'
      );
      expect(projectLayer).toBeDefined();
      expect(projectLayer.path).toContain('.drone-agent/config.json');
      expect(projectLayer.keys).toContain('ollama');
    });
  });

  describe('DroneConfigCapability', () => {
    it('getConfig returns the resolved config', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;
      const config = cap.getConfig();
      expect(config.ollama.host).toBe('http://127.0.0.1:11434');
    });

    it('getLayers returns the config layers', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;
      const layers = await cap.getLayers();
      expect(layers.length).toBeGreaterThanOrEqual(1);
      expect(layers[0].scope).toBe('default');
    });

    it('setValue writes a config value', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;
      await cap.setValue('project', 'ollama.model', 'capability-model');

      const { readFile } = await import('node:fs/promises');
      const written = JSON.parse(
        await readFile(
          path.join(projectDir, '.drone-agent', 'config.json'),
          'utf-8'
        )
      );
      expect(written.ollama.model).toBe('capability-model');
    });

    it('rebuild runs injectors in precedence order and mutates the shared engine config', async () => {
      const { projectDir } = await setupDirs();
      process.chdir(projectDir);

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });

      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;

      // Register two injectors with overlapping keys. Lower precedence runs
      // first (underlay); the higher-precedence injector's value must win
      // for the same key ("most local wins").
      cap.registerInjector({
        id: 'underlay',
        precedence: 50,
        inject: async () => ({
          llm: { active: 'underlay/model', provider: 'underlay' },
        }),
      });
      cap.registerInjector({
        id: 'local',
        precedence: 100,
        inject: async () => ({
          llm: { active: 'local/model', provider: 'local' },
        }),
      });

      const rebuilt = await cap.rebuild();
      expect(rebuilt.llm.active).toBe('local/model');
      expect(rebuilt.llm.provider).toBe('local');

      // The engine's shared config (registration.getConfig()) must also be
      // mutated in place so consumers like the llm broker / budget service
      // observe the underlay without an engine refresh path.
      const shared = engine.getConfig();
      expect(shared.llm.active).toBe('local/model');
      expect(shared.llm.provider).toBe('local');

      // The injector registry is module-level: unregister fakes so they
      // cannot leak into other tests' rebuild() calls.
      cap.unregisterInjector('underlay');
      cap.unregisterInjector('local');
    });
  });

  describe('rebuild underlay + disk preservation', () => {
    let beaconCap: DroneConfigCapability | null = null;

    afterEach(() => {
      if (beaconCap) {
        beaconCap.unregisterInjector('beacon');
        beaconCap = null;
      }
      delete process.env.DRONE_TEST_UNDERLAY_KEY;
      delete process.env.TEST_API_KEY;
    });

    it('preserves disk config (providers, llm.active, modelRoles) and applies the underlay on top', async () => {
      const { homeDir, projectDir } = await setupDirs();
      process.chdir(projectDir);
      await writeJson(path.join(homeDir, '.drone-agent', 'config.json'), {
        llm: {
          active: 'local/model',
          modelRoles: { image_describer: 'openai/vision-model' },
        },
        providers: {
          openrouter: {
            protocol: 'openrouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: '${TEST_API_KEY}',
          },
        },
      });
      process.env.TEST_API_KEY = 'sk-test-1234';

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;
      cap.registerInjector({
        id: 'beacon',
        precedence: 75,
        inject: async () => ({ compaction: { enabled: false } }),
      });
      const rebuilt = await cap.rebuild();
      delete process.env.TEST_API_KEY;
      const shared = engine.getConfig();

      expect(shared.providers.openrouter).toMatchObject({
        protocol: 'openrouter',
        apiKey: 'sk-test-1234',
      });
      expect(shared.llm.active).toBe('local/model');
      expect(shared.llm.modelRoles?.image_describer).toBe(
        'openai/vision-model'
      );
      expect(shared.compaction.enabled).toBe(false);
      expect(rebuilt.providers.openrouter).toBeDefined();
      expect(rebuilt.llm.active).toBe('local/model');
      cap.unregisterInjector('beacon');
    });

    it('lets disk config win over underlay values for the same key', async () => {
      const { homeDir, projectDir } = await setupDirs();
      process.chdir(projectDir);
      await writeJson(path.join(homeDir, '.drone-agent', 'config.json'), {
        llm: { active: 'local/model' },
      });

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;
      cap.registerInjector({
        id: 'beacon',
        precedence: 75,
        inject: async () => ({ llm: { active: 'swarm/model' } }),
      });

      await cap.rebuild();

      expect(engine.getConfig().llm.active).toBe('local/model');
      cap.unregisterInjector('beacon');
    });

    it('interpolates underlay ${VAR} templates from process env at rebuild (Phase A)', async () => {
      const { homeDir, projectDir } = await setupDirs();
      process.chdir(projectDir);
      await writeJson(path.join(homeDir, '.drone-agent', 'config.json'), {
        llm: { active: 'local/model' },
        providers: {
          openrouter: {
            protocol: 'openrouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: '${TEST_API_KEY}',
          },
        },
      });
      process.env.TEST_API_KEY = 'sk-test-1234';
      process.env.DRONE_TEST_UNDERLAY_KEY = 'sk-swarm-literal-5678';

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;
      beaconCap = cap;
      const warnings: string[] = [];
      cap.registerInjector(
        new BeaconConfigInjector('http://localhost:3457', (message: string) =>
          warnings.push(message)
        )
      );
      const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => [
          {
            key: 'providers.swarmtest',
            value:
              '{"protocol":"openrouter","apiKey":"${DRONE_TEST_UNDERLAY_KEY}"}',
          },
        ],
      } as unknown as Response);

      const rebuilt = await cap.rebuild();

      expect(fetchMock).toHaveBeenCalledWith('http://localhost:3457/config');
      expect(rebuilt.providers.swarmtest.apiKey).toBe('sk-swarm-literal-5678');
      expect(engine.getConfig().providers.swarmtest.apiKey).toBe(
        'sk-swarm-literal-5678'
      );
      expect(engine.getConfig().providers.openrouter).toMatchObject({
        protocol: 'openrouter',
        apiKey: 'sk-test-1234',
      });
      expect(warnings).toHaveLength(0);
    });

    it('drops unset-variable underlay rows and leaves disk config untouched (Phase B)', async () => {
      const { homeDir, projectDir } = await setupDirs();
      process.chdir(projectDir);
      await writeJson(path.join(homeDir, '.drone-agent', 'config.json'), {
        llm: { active: 'local/model' },
        providers: {
          openrouter: {
            protocol: 'openrouter',
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: '${TEST_API_KEY}',
          },
        },
      });
      process.env.TEST_API_KEY = 'sk-test-1234';

      const engine = createTestEngine({
        plugins: [createConfigPlugin()],
        config: createDefaultAgentConfig(),
        logger: silentLogger(),
      });
      await engine.initialize();

      const cap = engine.getCapability<DroneConfigCapability>('config')!;
      beaconCap = cap;
      const warnings: string[] = [];
      cap.registerInjector(
        new BeaconConfigInjector('http://localhost:3457', (message: string) =>
          warnings.push(message)
        )
      );
      const fetchMock = vi.spyOn(global, 'fetch').mockResolvedValue({
        ok: true,
        json: async () => [
          {
            key: 'providers.swarmtest',
            value:
              '{"protocol":"openrouter","apiKey":"${DRONE_TEST_UNDERLAY_KEY}"}',
          },
        ],
      } as unknown as Response);

      const rebuilt = await cap.rebuild();

      expect(fetchMock).toHaveBeenCalledWith('http://localhost:3457/config');
      expect(rebuilt.providers.swarmtest).toBeUndefined();
      expect(engine.getConfig().providers.swarmtest).toBeUndefined();
      expect(engine.getConfig().providers.openrouter).toMatchObject({
        protocol: 'openrouter',
        apiKey: 'sk-test-1234',
      });
      expect(warnings).toHaveLength(1);
      expect(warnings[0]).toContain('providers.swarmtest');
      expect(warnings[0]).toContain('DRONE_TEST_UNDERLAY_KEY');
    });
  });
});

import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { DiscoveredModel } from 'drone-core';
import { pickDefaultIndex, runFirstRunSetup } from '../src/first-run.js';

const { askMock, pickState } = vi.hoisted(() => ({
  askMock:
    vi.fn<
      (questions: Array<{ id: string }>) => Promise<Record<string, string>>
    >(),
  pickState: {
    lastModels: [] as string[],
    choose: (models: string[]): string => models[0],
  },
}));

vi.mock('../src/elicitation.js', () => ({
  createReadlineElicitation: () => ({
    ask: askMock,
  }),
}));

vi.mock('ink', async importOriginal => {
  const actual = await importOriginal<typeof import('ink')>();
  return {
    ...actual,
    render: (element: {
      props: { models: string[]; onSelect: (model: string) => void };
    }) => {
      const { models, onSelect } = element.props;
      pickState.lastModels = models;
      const chosen = pickState.choose(models);
      queueMicrotask(() => onSelect(chosen));
      return { unmount: () => {} };
    },
  };
});

type MinimalEngine = {
  getCapability: <T>(pluginId: string) => T | undefined;
  enablePlugin: (pluginId: string) => Promise<boolean>;
};

type MinimalConversation = {
  setModel: (model: string) => void;
};

type MinimalLogger = {
  info: (message: string) => void;
  warn: (message: string) => void;
};

type CloudId = 'openai' | 'anthropic' | 'openrouter';

function makeEngine(options: {
  cloud?: Partial<Record<CloudId, DiscoveredModel[]>>;
  discoverError?: boolean;
  applyLive?: (partial: unknown) => void;
}): { engine: MinimalEngine; enabled: string[] } {
  const enabled: string[] = [];
  const engine: MinimalEngine = {
    enablePlugin: async pluginId => {
      enabled.push(pluginId);
      return true;
    },
    getCapability: <T>(pluginId: string) => {
      if (pluginId === 'config') {
        return { applyLive: options.applyLive } as T;
      }
      const models = options.cloud?.[pluginId as CloudId];
      if (models) {
        return {
          driver: {
            discoverModels: async () => {
              if (options.discoverError) {
                throw new Error('discovery boom');
              }
              return models;
            },
          },
        } as T;
      }
      return undefined;
    },
  };
  return { engine, enabled };
}

function makeConversation(setModel = vi.fn()): MinimalConversation {
  return { setModel };
}

function makeLogger(): MinimalLogger {
  return { info: () => {}, warn: () => {} };
}

describe('pickDefaultIndex', () => {
  it('picks the first tool-capable model without ~ or :', () => {
    const models: DiscoveredModel[] = [
      { id: '~alias', supportsTools: true },
      { id: 'vendor/model:free', supportsTools: true },
      { id: 'vendor/plain', supportsTools: true },
      { id: 'vendor/other', supportsTools: true },
    ];
    expect(pickDefaultIndex(models)).toBe(2);
  });

  it('falls back to the first model when none qualify', () => {
    const models: DiscoveredModel[] = [
      { id: '~alias', supportsTools: true },
      { id: 'vendor/model:free', supportsTools: true },
    ];
    expect(pickDefaultIndex(models)).toBe(0);
  });
});

describe('runFirstRunSetup', () => {
  const tempDirs: string[] = [];
  const touchedVars = [
    'OPENAI_API_KEY',
    'OPENROUTER_API_KEY',
    'ANTHROPIC_API_KEY',
  ];

  async function makeConfigDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'drone-first-run-'));
    tempDirs.push(dir);
    return dir;
  }

  function configPath(configDir: string): string {
    return path.join(configDir, '.drone-agent', 'config.json');
  }

  function envPath(configDir: string): string {
    return path.join(configDir, '.drone-agent', 'env');
  }

  async function readConfig(
    configDir: string
  ): Promise<Record<string, unknown>> {
    return JSON.parse(await readFile(configPath(configDir), 'utf8')) as Record<
      string,
      unknown
    >;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    pickState.lastModels = [];
    pickState.choose = models => models[0];
    for (const name of touchedVars) {
      delete process.env[name];
    }
  });

  afterEach(async () => {
    for (const name of touchedVars) {
      delete process.env[name];
    }
    await Promise.all(
      tempDirs.map(dir => rm(dir, { recursive: true, force: true }))
    );
    tempDirs.length = 0;
  });

  it('drives the picker from discovery and writes template+literal correctly', async () => {
    const configDir = await makeConfigDir();
    const discovered: DiscoveredModel[] = [
      { id: 'gpt-4o', supportsTools: true, contextWindow: 128000 },
      { id: 'gpt-4.1', supportsTools: true },
    ];
    const applied: unknown[] = [];
    const { engine, enabled } = makeEngine({
      cloud: { openai: discovered },
      applyLive: partial => applied.push(partial),
    });
    const setModel = vi.fn();
    pickState.choose = models => {
      expect(models).toEqual(['gpt-4o', 'gpt-4.1']);
      return 'gpt-4o';
    };

    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });

    await runFirstRunSetup(
      engine as never,
      makeConversation(setModel) as never,
      makeLogger() as never,
      { configDir }
    );

    expect(enabled).toContain('openai');
    const written = await readConfig(configDir);
    expect(written['enabledPlugins']).toEqual({ openai: true });
    expect((written['llm'] as { active: string }).active).toBe('openai/gpt-4o');
    const provider = (
      written['providers'] as Record<
        string,
        { apiKey: string; models: Record<string, unknown> }
      >
    )['openai'];
    expect(provider.apiKey).toBe('${OPENAI_API_KEY}');
    expect(provider.models['gpt-4o']).toEqual({ contextWindow: 128000 });

    expect(setModel).toHaveBeenCalledWith('openai/gpt-4o');

    expect(applied).toHaveLength(1);
    const live = applied[0] as {
      providers: Record<string, { apiKey: string }>;
      llm: { active: string };
    };
    expect(live.providers['openai'].apiKey).toBe('sk-test-openai');
    expect(live.llm.active).toBe('openai/gpt-4o');

    const envContents = await readFile(envPath(configDir), 'utf8');
    expect(envContents).toContain('OPENAI_API_KEY=sk-test-openai');
    expect(process.env['OPENAI_API_KEY']).toBe('sk-test-openai');
  });

  it('falls back to the seed list plus a freeform id on discovery failure', async () => {
    const configDir = await makeConfigDir();
    const { engine } = makeEngine({
      cloud: { openrouter: [] },
      discoverError: true,
    });
    const setModel = vi.fn();
    pickState.choose = models => {
      expect(models).toContain('anthropic/claude-3.5-sonnet');
      return models[0];
    };

    askMock.mockResolvedValueOnce({ provider: 'openrouter' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-or-v1-test' });
    askMock.mockResolvedValueOnce({ model: 'custom/model-x' });

    await runFirstRunSetup(
      engine as never,
      makeConversation(setModel) as never,
      makeLogger() as never,
      { configDir }
    );

    const written = await readConfig(configDir);
    expect((written['llm'] as { active: string }).active).toBe(
      'openrouter/custom/model-x'
    );
    expect(setModel).toHaveBeenCalledWith('openrouter/custom/model-x');

    const envContents = await readFile(envPath(configDir), 'utf8');
    expect(envContents).toContain('OPENROUTER_API_KEY=sk-or-v1-test');
  });

  it('writes the env file with mode 0600', async () => {
    const configDir = await makeConfigDir();
    const { engine } = makeEngine({
      cloud: { openai: [{ id: 'gpt-4.1', supportsTools: true }] },
    });
    pickState.choose = () => 'gpt-4.1';

    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });

    await runFirstRunSetup(
      engine as never,
      makeConversation() as never,
      makeLogger() as never,
      { configDir }
    );

    expect((await stat(envPath(configDir))).mode & 0o777).toBe(0o600);
  });

  it('writes the Anthropic key to the env file', async () => {
    const configDir = await makeConfigDir();
    const { engine } = makeEngine({
      cloud: {
        anthropic: [{ id: 'claude-sonnet-4-6', supportsTools: true }],
      },
    });
    pickState.choose = () => 'claude-sonnet-4-6';

    askMock.mockResolvedValueOnce({ provider: 'anthropic' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-ant-test' });

    await runFirstRunSetup(
      engine as never,
      makeConversation() as never,
      makeLogger() as never,
      { configDir }
    );

    const written = await readConfig(configDir);
    expect(written['enabledPlugins']).toEqual({ anthropic: true });
    expect((written['llm'] as { active: string }).active).toBe(
      'anthropic/claude-sonnet-4-6'
    );

    const envContents = await readFile(envPath(configDir), 'utf8');
    expect(envContents).toContain('ANTHROPIC_API_KEY=sk-ant-test');
  });

  it('preserves another variable already in the env file', async () => {
    const configDir = await makeConfigDir();
    const dir = path.join(configDir, '.drone-agent');
    await mkdir(dir, { recursive: true });
    await writeFile(envPath(configDir), 'OTHER_VAR=keepme\n');

    const { engine } = makeEngine({
      cloud: { openai: [{ id: 'gpt-4o', supportsTools: true }] },
    });
    pickState.choose = () => 'gpt-4o';

    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });

    await runFirstRunSetup(
      engine as never,
      makeConversation() as never,
      makeLogger() as never,
      { configDir }
    );

    const envContents = await readFile(envPath(configDir), 'utf8');
    expect(envContents).toContain('OTHER_VAR=keepme');
    expect(envContents).toContain('OPENAI_API_KEY=sk-test-openai');
  });

  it('writes under --config-dir, not the home directory', async () => {
    const configDir = await makeConfigDir();
    const { engine } = makeEngine({
      cloud: { openai: [{ id: 'gpt-4o', supportsTools: true }] },
    });
    pickState.choose = () => 'gpt-4o';

    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });

    await runFirstRunSetup(
      engine as never,
      makeConversation() as never,
      makeLogger() as never,
      { configDir }
    );

    expect(await readFile(configPath(configDir), 'utf8')).toBeTruthy();
    expect(await readFile(envPath(configDir), 'utf8')).toBeTruthy();
  });

  it('does not throw when the new provider is not active yet', async () => {
    const configDir = await makeConfigDir();
    const { engine } = makeEngine({
      cloud: { openrouter: [{ id: 'openai/gpt-4o', supportsTools: true }] },
    });
    pickState.choose = () => 'openai/gpt-4o';

    askMock.mockResolvedValueOnce({ provider: 'openrouter' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-or-v1-test' });

    const setModel = vi.fn(() => {
      throw new Error('LLM provider "openai" is not available');
    });

    await expect(
      runFirstRunSetup(
        engine as never,
        makeConversation(setModel) as never,
        makeLogger() as never,
        { configDir }
      )
    ).resolves.toBeUndefined();

    expect(await readFile(envPath(configDir), 'utf8')).toContain(
      'OPENROUTER_API_KEY=sk-or-v1-test'
    );
  });
});

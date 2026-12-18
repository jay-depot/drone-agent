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
import { runFirstRunSetup } from '../src/first-run.js';

const { askMock } = vi.hoisted(() => ({
  askMock:
    vi.fn<
      (questions: Array<{ id: string }>) => Promise<Record<string, string>>
    >(),
}));

vi.mock('../src/elicitation.js', () => ({
  createReadlineElicitation: () => ({
    ask: askMock,
  }),
}));

type MinimalEngine = {
  getCapability: <T>(pluginId: string) => T | undefined;
};

type MinimalConversation = {
  setModel: (model: string) => void;
};

type MinimalLogger = {
  info: (message: string) => void;
  warn: (message: string) => void;
};

function makeEngineWithoutOllama(): MinimalEngine {
  return {
    getCapability: () => undefined,
  };
}

function makeConversation(setModel = vi.fn()): MinimalConversation {
  return {
    setModel,
  };
}

function makeLogger(): MinimalLogger {
  return {
    info: () => {},
    warn: () => {},
  };
}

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

  it('writes the OpenAI key to the env file and a template to config', async () => {
    const configDir = await makeConfigDir();
    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });
    askMock.mockResolvedValueOnce({ model: 'gpt-4o' });

    const setModel = vi.fn();

    await runFirstRunSetup(
      makeEngineWithoutOllama() as never,
      makeConversation(setModel) as never,
      makeLogger() as never,
      { configDir }
    );

    const written = await readConfig(configDir);
    expect(written['enabledPlugins']).toEqual({ openai: true });
    expect((written['llm'] as { active: string }).active).toBe('openai/gpt-4o');
    const provider = (
      written['providers'] as Record<string, { apiKey: string }>
    )['openai'];
    expect(provider.apiKey).toBe('${OPENAI_API_KEY}');

    const envContents = await readFile(envPath(configDir), 'utf8');
    expect(envContents).toContain('OPENAI_API_KEY=sk-test-openai');
    expect(process.env['OPENAI_API_KEY']).toBe('sk-test-openai');
    expect(setModel).toHaveBeenCalledWith('gpt-4o');
  });

  it('writes the env file with mode 0600', async () => {
    const configDir = await makeConfigDir();
    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });
    askMock.mockResolvedValueOnce({ model: 'gpt-4.1' });

    await runFirstRunSetup(
      makeEngineWithoutOllama() as never,
      makeConversation() as never,
      makeLogger() as never,
      { configDir }
    );

    expect((await stat(envPath(configDir))).mode & 0o777).toBe(0o600);
  });

  it('writes the OpenRouter key as a template and the key to the env file', async () => {
    const configDir = await makeConfigDir();
    askMock.mockResolvedValueOnce({ provider: 'openrouter' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-or-v1-test' });
    askMock.mockResolvedValueOnce({ model: 'openai/gpt-4o' });

    await runFirstRunSetup(
      makeEngineWithoutOllama() as never,
      makeConversation() as never,
      makeLogger() as never,
      { configDir }
    );

    const written = await readConfig(configDir);
    expect(written['enabledPlugins']).toEqual({ openrouter: true });
    expect((written['llm'] as { active: string }).active).toBe(
      'openrouter/openai/gpt-4o'
    );
    const provider = (
      written['providers'] as Record<string, { apiKey: string }>
    )['openrouter'];
    expect(provider.apiKey).toBe('${OPENROUTER_API_KEY}');

    const envContents = await readFile(envPath(configDir), 'utf8');
    expect(envContents).toContain('OPENROUTER_API_KEY=sk-or-v1-test');
  });

  it('writes the Anthropic key to the env file', async () => {
    const configDir = await makeConfigDir();
    askMock.mockResolvedValueOnce({ provider: 'anthropic' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-ant-test' });
    askMock.mockResolvedValueOnce({ model: 'claude-sonnet-4-6' });

    await runFirstRunSetup(
      makeEngineWithoutOllama() as never,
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

    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });
    askMock.mockResolvedValueOnce({ model: 'gpt-4o' });

    await runFirstRunSetup(
      makeEngineWithoutOllama() as never,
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
    askMock.mockResolvedValueOnce({ provider: 'openai' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-test-openai' });
    askMock.mockResolvedValueOnce({ model: 'gpt-4o' });

    await runFirstRunSetup(
      makeEngineWithoutOllama() as never,
      makeConversation() as never,
      makeLogger() as never,
      { configDir }
    );

    expect(await readFile(configPath(configDir), 'utf8')).toBeTruthy();
    expect(await readFile(envPath(configDir), 'utf8')).toBeTruthy();
  });

  it('does not throw when the new provider is not active yet', async () => {
    const configDir = await makeConfigDir();
    askMock.mockResolvedValueOnce({ provider: 'openrouter' });
    askMock.mockResolvedValueOnce({ apiKey: 'sk-or-v1-test' });
    askMock.mockResolvedValueOnce({ model: 'openai/gpt-4o' });

    const setModel = vi.fn(() => {
      throw new Error('LLM provider "openai" is not available');
    });

    await expect(
      runFirstRunSetup(
        makeEngineWithoutOllama() as never,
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

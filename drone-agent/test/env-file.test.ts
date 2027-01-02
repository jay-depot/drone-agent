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
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  loadEnvFile,
  parseEnvFile,
  resolveEnvFilePath,
  upsertEnvVar,
} from '../src/runtime/env-file.js';
import { loadAgentConfig } from '../src/runtime/config.js';

describe('parseEnvFile', () => {
  it('parses a plain KEY=VALUE line', () => {
    expect(parseEnvFile('FOO=bar')).toEqual({
      entries: { FOO: 'bar' },
      badLines: [],
    });
  });

  it('ignores blank lines and comments', () => {
    const parsed = parseEnvFile('\n# a comment\n\nFOO=bar\n');
    expect(parsed.entries).toEqual({ FOO: 'bar' });
    expect(parsed.badLines).toEqual([]);
  });

  it('handles CRLF line endings', () => {
    expect(parseEnvFile('FOO=bar\r\nBAZ=qux\r\n').entries).toEqual({
      FOO: 'bar',
      BAZ: 'qux',
    });
  });

  it('strips matching outer quotes', () => {
    expect(parseEnvFile('A="x y"\nB=\'z\'\n').entries).toEqual({
      A: 'x y',
      B: 'z',
    });
  });

  it('keeps an = inside the value', () => {
    expect(parseEnvFile('TOKEN=abc=def').entries).toEqual({ TOKEN: 'abc=def' });
  });

  it('reports a line with no = as bad', () => {
    expect(parseEnvFile('FOO=bar\nnope\n').badLines).toEqual([2]);
  });

  it('reports a line with an invalid key as bad', () => {
    expect(parseEnvFile('1BAD=value\n').badLines).toEqual([1]);
  });
});

describe('resolveEnvFilePath', () => {
  it('defaults to the home directory', () => {
    expect(resolveEnvFilePath()).toBe(
      path.join(process.env['HOME'] ?? '', '.drone-agent', 'env')
    );
  });

  it('uses the config dir when provided', () => {
    expect(resolveEnvFilePath('/custom')).toBe(
      path.join('/custom', '.drone-agent', 'env')
    );
  });

  it('lets an explicit path win outright', () => {
    expect(resolveEnvFilePath('/custom', '/somewhere/else.env')).toBe(
      path.resolve('/somewhere/else.env')
    );
  });
});

describe('loadEnvFile', () => {
  const tempDirs: string[] = [];
  const touchedVars: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'drone-env-'));
    tempDirs.push(dir);
    return dir;
  }

  function makeLogger(): { warn: (message: string) => void } {
    return { warn: vi.fn() };
  }

  afterEach(async () => {
    for (const name of touchedVars) {
      delete process.env[name];
    }
    touchedVars.length = 0;
    await Promise.all(
      tempDirs.map(dir => rm(dir, { recursive: true, force: true }))
    );
    tempDirs.length = 0;
  });

  it('sets variables that are not already set', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');
    await writeFile(file, 'DRONE_TEST_A=one\nDRONE_TEST_B=two\n');
    touchedVars.push('DRONE_TEST_A', 'DRONE_TEST_B');

    const result = await loadEnvFile(file, makeLogger());

    expect(process.env['DRONE_TEST_A']).toBe('one');
    expect(process.env['DRONE_TEST_B']).toBe('two');
    expect(result.loaded.sort()).toEqual(['DRONE_TEST_A', 'DRONE_TEST_B']);
    expect(result.skipped).toBe(0);
  });

  it('does not overwrite a variable that is already set', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');
    await writeFile(file, 'DRONE_TEST_C=from-file\n');
    process.env['DRONE_TEST_C'] = 'from-shell';
    touchedVars.push('DRONE_TEST_C');

    await loadEnvFile(file, makeLogger());

    expect(process.env['DRONE_TEST_C']).toBe('from-shell');
  });

  it('is a no-op when the file is missing', async () => {
    const dir = await makeTempDir();
    const logger = makeLogger();

    const result = await loadEnvFile(path.join(dir, 'absent'), logger);

    expect(result).toEqual({ loaded: [], skipped: 0 });
    expect(logger.warn).not.toHaveBeenCalled();
  });

  it('warns once per malformed line and counts them', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');
    await writeFile(file, 'DRONE_TEST_D=ok\nnot-a-pair\n=novalue\n');
    touchedVars.push('DRONE_TEST_D');
    const logger = makeLogger();

    const result = await loadEnvFile(file, logger);

    expect(result.skipped).toBe(2);
    expect(logger.warn).toHaveBeenCalledTimes(2);
    expect(process.env['DRONE_TEST_D']).toBe('ok');
  });
});

describe('upsertEnvVar', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'drone-env-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    await Promise.all(
      tempDirs.map(dir => rm(dir, { recursive: true, force: true }))
    );
    tempDirs.length = 0;
  });

  it('creates a new file with mode 0600', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');

    await upsertEnvVar(file, 'OPENAI_API_KEY', 'sk-test');

    expect(await readFile(file, 'utf8')).toBe('OPENAI_API_KEY=sk-test\n');
    expect((await stat(file)).mode & 0o777).toBe(0o600);
  });

  it('updates an existing key in place', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');
    await writeFile(file, 'FOO=old\nBAR=keep\n');

    await upsertEnvVar(file, 'FOO', 'new');

    expect(await readFile(file, 'utf8')).toBe('FOO=new\nBAR=keep\n');
  });

  it('appends a new key and keeps other lines', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');
    await writeFile(file, '# comment\nFOO=bar\n');

    await upsertEnvVar(file, 'BAZ', 'qux');

    expect(await readFile(file, 'utf8')).toBe('# comment\nFOO=bar\nBAZ=qux\n');
  });

  it('quotes a value that contains a space', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');

    await upsertEnvVar(file, 'WITH_SPACE', 'a b');

    expect(await readFile(file, 'utf8')).toBe('WITH_SPACE="a b"\n');
  });

  it('preserves a comment and other variables across an update', async () => {
    const dir = await makeTempDir();
    const file = path.join(dir, 'env');
    await writeFile(file, '# keys\nA=1\nB=2\n');

    await upsertEnvVar(file, 'A', '9');

    expect(await readFile(file, 'utf8')).toBe('# keys\nA=9\nB=2\n');
  });
});

describe('env file → config end to end', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'drone-env-e2e-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    delete process.env['DRONE_E2E_OPENAI_KEY'];
    await Promise.all(
      tempDirs.map(dir => rm(dir, { recursive: true, force: true }))
    );
    tempDirs.length = 0;
  });

  it('resolves a ${VAR} template from a loaded env file, and throws without it', async () => {
    delete process.env['DRONE_E2E_OPENAI_KEY'];
    const configDir = await makeTempDir();
    const dotDir = path.join(configDir, '.drone-agent');
    await mkdir(dotDir, { recursive: true });
    await writeFile(
      path.join(dotDir, 'config.json'),
      JSON.stringify({
        providers: {
          openai: {
            protocol: 'openai',
            apiKey: '${DRONE_E2E_OPENAI_KEY}',
            models: { 'gpt-4o': {} },
          },
        },
      })
    );
    const envFile = path.join(dotDir, 'env');
    await writeFile(envFile, 'DRONE_E2E_OPENAI_KEY=sk-e2e\n');
    const cwd = await makeTempDir();

    await loadEnvFile(envFile, { warn: () => {} });
    const resolved = await loadAgentConfig(cwd, { configDir });
    expect(resolved.config.providers['openai']?.apiKey).toBe('sk-e2e');

    delete process.env['DRONE_E2E_OPENAI_KEY'];
    await expect(loadAgentConfig(cwd, { configDir })).rejects.toThrow(
      /unset environment variable DRONE_E2E_OPENAI_KEY/
    );
  });
});

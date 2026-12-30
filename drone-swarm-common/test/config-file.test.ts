import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  loadConfigFile,
  mergeConfig,
  defaultCaConfig,
  validateConfigFile,
} from '../src/config-file.js';

describe('validateConfigFile', () => {
  it('accepts a fully valid config', () => {
    const errors = validateConfigFile({
      port: 3457,
      host: '0.0.0.0',
      webPort: 8080,
      webHost: '127.0.0.1',
      dbPath: '/tmp/x.db',
      sessionEnd: {
        type: 'command',
        command: 'echo done {session_id}',
      },
    });
    expect(errors).toEqual([]);
  });

  it('accepts an empty object', () => {
    expect(validateConfigFile({})).toEqual([]);
  });

  it('rejects non-object values', () => {
    expect(validateConfigFile(null)).toEqual([
      'config file must be a JSON object',
    ]);
    expect(validateConfigFile([1, 2])).toEqual([
      'config file must be a JSON object',
    ]);
    expect(validateConfigFile('nope')).toEqual([
      'config file must be a JSON object',
    ]);
  });

  it('rejects unknown top-level keys', () => {
    expect(validateConfigFile({ prot: 1234 })).toEqual(['unknown key "prot"']);
  });

  it('rejects wrong-typed scalars', () => {
    expect(validateConfigFile({ port: 'x' })).toEqual([
      '"port" must be a finite number',
    ]);
    expect(validateConfigFile({ webPort: NaN })).toEqual([
      '"webPort" must be a finite number',
    ]);
    expect(validateConfigFile({ host: 42 })).toEqual([
      '"host" must be a string',
    ]);
    expect(validateConfigFile({ dbPath: {} })).toEqual([
      '"dbPath" must be a string',
    ]);
    expect(validateConfigFile({ useHttps: 'yes' })).toEqual([
      'unknown key "useHttps"',
    ]);
  });

  it('collects multiple errors at once', () => {
    const errors = validateConfigFile({ port: 'x', host: 1 });
    expect(errors).toEqual([
      '"port" must be a finite number',
      '"host" must be a string',
    ]);
  });

  it('rejects invalid sessionEnd variants', () => {
    expect(validateConfigFile({ sessionEnd: {} })).toEqual([
      '"sessionEnd.type" must be "command" or "spawn"',
    ]);
    expect(validateConfigFile({ sessionEnd: { type: 'nope' } })).toEqual([
      '"sessionEnd.type" must be "command" or "spawn"',
    ]);
    expect(
      validateConfigFile({ sessionEnd: { type: 'command', command: '' } })
    ).toEqual(['"sessionEnd.command" must be a non-empty string']);
    expect(
      validateConfigFile({
        sessionEnd: { type: 'command', command: 'x', persona: 'p' },
      })
    ).toEqual(['unknown key "sessionEnd.persona" for type "command"']);
    expect(validateConfigFile({ sessionEnd: { type: 'spawn' } })).toEqual([
      '"sessionEnd.persona" must be a non-empty string',
    ]);
    expect(
      validateConfigFile({
        sessionEnd: {
          type: 'command',
          command: 'x',
          commandTimeoutMs: 0,
        },
      })
    ).toEqual(['"sessionEnd.commandTimeoutMs" must be a positive number']);
    expect(
      validateConfigFile({
        sessionEnd: {
          type: 'command',
          command: 'x',
          commandTimeoutMs: -1,
        },
      })
    ).toEqual(['"sessionEnd.commandTimeoutMs" must be a positive number']);
    expect(
      validateConfigFile({
        sessionEnd: {
          type: 'command',
          command: 'x',
          commandTimeoutMs: 'five minutes',
        },
      })
    ).toEqual(['"sessionEnd.commandTimeoutMs" must be a positive number']);
    expect(
      validateConfigFile({
        sessionEnd: { type: 'spawn', persona: 'p', commandTimeoutMs: 1000 },
      })
    ).toEqual(['unknown key "sessionEnd.commandTimeoutMs" for type "spawn"']);
    expect(
      validateConfigFile({
        sessionEnd: { type: 'spawn', persona: 'p', beaconId: 9 },
      })
    ).toEqual(['"sessionEnd.beaconId" must be a string']);
    expect(
      validateConfigFile({
        sessionEnd: { type: 'spawn', persona: 'p', extra: true },
      })
    ).toEqual(['unknown key "sessionEnd.extra" for type "spawn"']);
    expect(validateConfigFile({ sessionEnd: 'command' })).toEqual([
      '"sessionEnd" must be an object',
    ]);
  });

  it('accepts both sessionEnd variants with exact keys only', () => {
    expect(
      validateConfigFile({
        sessionEnd: { type: 'command', command: 'run.sh {session_id}' },
      })
    ).toEqual([]);
    expect(
      validateConfigFile({
        sessionEnd: {
          type: 'command',
          command: 'run.sh {session_id}',
          commandTimeoutMs: 300000,
        },
      })
    ).toEqual([]);
    expect(
      validateConfigFile({
        sessionEnd: { type: 'spawn', persona: 'librarian' },
      })
    ).toEqual([]);
    expect(
      validateConfigFile({
        sessionEnd: { type: 'spawn', persona: 'librarian', beaconId: 'b-1' },
      })
    ).toEqual([]);
  });

  it('accepts a valid spawnRoots config', () => {
    expect(
      validateConfigFile({
        spawnRoots: {
          paths: ['/home/user/', '/home/user/Projects/*'],
          default: '/home/user/',
        },
      })
    ).toEqual([]);
  });

  it('rejects invalid spawnRoots configs', () => {
    expect(validateConfigFile({ spawnRoots: 'nope' })).toEqual([
      '"spawnRoots" must be an object',
    ]);
    expect(validateConfigFile({ spawnRoots: {} })).toEqual([
      '"spawnRoots.paths" must be a non-empty array of non-empty strings',
      '"spawnRoots.default" must be a non-empty string',
    ]);
    expect(
      validateConfigFile({
        spawnRoots: { paths: [], default: '/x' },
      })
    ).toEqual([
      '"spawnRoots.paths" must be a non-empty array of non-empty strings',
    ]);
    expect(
      validateConfigFile({
        spawnRoots: { paths: ['/x'], default: '' },
      })
    ).toEqual(['"spawnRoots.default" must be a non-empty string']);
    expect(
      validateConfigFile({
        spawnRoots: { paths: ['/x'], default: '/x', extra: true },
      })
    ).toEqual(['unknown key "spawnRoots.extra"']);
  });
  it('accepts a valid embedding config', () => {
    expect(
      validateConfigFile({
        embedding: {
          backend: 'onnx',
          model: 'nomic-embed-text-v1.5',
          onnx: { dtype: 'q8', device: 'cpu', cacheDir: '/tmp/models' },
        },
      })
    ).toEqual([]);
    expect(
      validateConfigFile({
        embedding: { backend: 'ollama', model: 'nomic-embed-text-v1.5' },
      })
    ).toEqual([]);
  });

  it('rejects an unknown embedding backend', () => {
    expect(
      validateConfigFile({ embedding: { backend: 'wasm', model: 'x' } })
    ).toEqual(['"embedding.backend" must be "onnx" or "ollama"']);
  });

  it('rejects an empty embedding model', () => {
    expect(
      validateConfigFile({ embedding: { backend: 'onnx', model: '   ' } })
    ).toEqual(['"embedding.model" must be a non-empty string']);
  });

  it('rejects a non-object embedding block or sub-block', () => {
    expect(validateConfigFile({ embedding: 'onnx' })).toEqual([
      '"embedding" must be an object',
    ]);
    expect(
      validateConfigFile({
        embedding: { backend: 'onnx', model: 'x', ollama: 'host' },
      })
    ).toEqual(['"embedding.ollama" must be an object']);
  });

  it('rejects unknown keys inside the embedding block', () => {
    expect(
      validateConfigFile({
        embedding: { backend: 'onnx', model: 'x', extra: 1 },
      })
    ).toEqual(['unknown key "embedding.extra"']);
  });

  it('accepts the embedding.enabled opt-out flag', () => {
    expect(
      validateConfigFile({
        embedding: {
          enabled: false,
          backend: 'onnx',
          model: 'nomic-embed-text-v1.5',
        },
      })
    ).toEqual([]);
  });

  it('rejects a non-boolean embedding.enabled', () => {
    expect(
      validateConfigFile({
        embedding: { enabled: 'no', backend: 'onnx', model: 'x' },
      })
    ).toEqual(['"embedding.enabled" must be a boolean']);
  });

  it('accepts a valid embedding.onnx.threadFraction', () => {
    expect(
      validateConfigFile({
        embedding: {
          backend: 'onnx',
          model: 'x',
          onnx: { threadFraction: 0.5 },
        },
      })
    ).toEqual([]);
  });

  it('rejects an out-of-range embedding.onnx.threadFraction', () => {
    expect(
      validateConfigFile({
        embedding: {
          backend: 'onnx',
          model: 'x',
          onnx: { threadFraction: 0 },
        },
      })
    ).toEqual(['"embedding.onnx.threadFraction" must be a number in (0, 1]']);
    expect(
      validateConfigFile({
        embedding: {
          backend: 'onnx',
          model: 'x',
          onnx: { threadFraction: 1.5 },
        },
      })
    ).toEqual(['"embedding.onnx.threadFraction" must be a number in (0, 1]']);
  });

  it('rejects a non-number embedding.onnx.threadFraction', () => {
    expect(
      validateConfigFile({
        embedding: {
          backend: 'onnx',
          model: 'x',
          onnx: { threadFraction: 'half' },
        },
      })
    ).toEqual(['"embedding.onnx.threadFraction" must be a number in (0, 1]']);
  });

  it('accepts a valid wikiIndex block', () => {
    expect(
      validateConfigFile({
        wikiIndex: {
          sweepIntervalMs: 300000,
          pacingMs: 50,
          writeReindexDebounceMs: 5000,
        },
      })
    ).toEqual([]);
    expect(validateConfigFile({ wikiIndex: {} })).toEqual([]);
  });

  it('rejects an unknown key inside the wikiIndex block', () => {
    expect(
      validateConfigFile({
        wikiIndex: { sweepIntervalMs: 300000, extra: 1 },
      })
    ).toEqual(['unknown key "wikiIndex.extra"']);
  });

  it('rejects a non-finite number inside the wikiIndex block', () => {
    expect(validateConfigFile({ wikiIndex: { pacingMs: NaN } })).toEqual([
      '"wikiIndex.pacingMs" must be a finite number',
    ]);
    expect(
      validateConfigFile({ wikiIndex: { sweepIntervalMs: Infinity } })
    ).toEqual(['"wikiIndex.sweepIntervalMs" must be a finite number']);
    expect(
      validateConfigFile({ wikiIndex: { writeReindexDebounceMs: '5000' } })
    ).toEqual(['"wikiIndex.writeReindexDebounceMs" must be a finite number']);
  });

  it('accepts a valid ca block and fills the default', () => {
    expect(validateConfigFile({ ca: { clientCertTtlHours: 12 } })).toEqual([]);
    expect(validateConfigFile({ ca: {} })).toEqual([]);
    expect(defaultCaConfig()).toEqual({
      clientCertTtlHours: 24,
      sessionCertTtlHours: 1,
    });
  });

  it('accepts a valid localNodeDirs array', () => {
    expect(
      validateConfigFile({ localNodeDirs: ['~/.drone-beacon', '/srv/node'] })
    ).toEqual([]);
  });

  it('rejects a malformed localNodeDirs value', () => {
    expect(validateConfigFile({ localNodeDirs: 'nope' })).toEqual([
      '"localNodeDirs" must be an array of non-empty strings',
    ]);
    expect(validateConfigFile({ localNodeDirs: [''] })).toEqual([
      '"localNodeDirs" must be an array of non-empty strings',
    ]);
    expect(validateConfigFile({ localNodeDirs: [42] })).toEqual([
      '"localNodeDirs" must be an array of non-empty strings',
    ]);
  });

  it('rejects a non-positive clientCertTtlHours', () => {
    expect(validateConfigFile({ ca: { clientCertTtlHours: 0 } })).toEqual([
      '"ca.clientCertTtlHours" must be a positive finite number',
    ]);
    expect(validateConfigFile({ ca: { clientCertTtlHours: -1 } })).toEqual([
      '"ca.clientCertTtlHours" must be a positive finite number',
    ]);
    expect(
      validateConfigFile({ ca: { clientCertTtlHours: Infinity } })
    ).toEqual(['"ca.clientCertTtlHours" must be a positive finite number']);
  });

  it('rejects unknown keys inside the ca block', () => {
    expect(validateConfigFile({ ca: { ttl: 12 } })).toEqual([
      'unknown key "ca.ttl"',
    ]);
  });
});

describe('loadConfigFile', () => {
  let dir: string;

  beforeAll(async () => {
    dir = await mkdtemp(path.join(tmpdir(), 'config-file-test-'));
  });

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  it('loads and validates a valid file', async () => {
    const file = path.join(dir, 'good.json');
    await writeFile(
      file,
      JSON.stringify({
        port: 4000,
        sessionEnd: { type: 'command', command: 'true' },
      })
    );
    await expect(loadConfigFile(file)).resolves.toEqual({
      port: 4000,
      sessionEnd: { type: 'command', command: 'true' },
    });
  });

  it('throws with clear error for missing file', async () => {
    const file = path.join(dir, 'missing.json');
    await expect(loadConfigFile(file)).rejects.toThrow(
      `Config file ${file} does not exist`
    );
  });

  it('throws for invalid JSON', async () => {
    const file = path.join(dir, 'bad.json');
    await writeFile(file, '{not json');
    await expect(loadConfigFile(file)).rejects.toThrow(/not valid JSON/);
  });

  it('throws for a directory path', async () => {
    await expect(loadConfigFile(dir)).rejects.toThrow(/is a directory/);
  });

  it('reports validation problems with the file path prefixed', async () => {
    const file = path.join(dir, 'invalid.json');
    await writeFile(file, JSON.stringify({ prot: 1 }));
    await expect(loadConfigFile(file)).rejects.toThrow(
      /is invalid:[\s\S]*unknown key "prot"/
    );
  });
});

describe('mergeConfig', () => {
  interface Example {
    port: number;
    host?: string;
    sessionEnd?: { type: string; command?: string; persona?: string };
  }

  it('returns defaults when only defaults given', () => {
    const defaults: Example = { port: 3457 };
    expect(mergeConfig(defaults)).toEqual({ port: 3457 });
  });

  it('lets later sources win per top-level key', () => {
    const merged = mergeConfig<Example>(
      { port: 3457, host: 'a', sessionEnd: { type: 'command' } },
      { port: 4000 }
    );
    expect(merged).toEqual({
      port: 4000,
      host: 'a',
      sessionEnd: { type: 'command' },
    });
  });

  it('skips undefined sources and undefined values', () => {
    const merged = mergeConfig<Example>(
      undefined,
      { port: 1 },
      { port: undefined as unknown as number, host: 'b' }
    );
    expect(merged).toEqual({ port: 1, host: 'b' });
  });

  it('deep-merges sessionEnd across sources', () => {
    const merged = mergeConfig<Example>(
      { port: 1, sessionEnd: { type: 'command', command: 'one' } },
      { port: 2, sessionEnd: { type: 'command', command: 'two' } }
    );
    expect(merged.sessionEnd).toEqual({ type: 'command', command: 'two' });
  });

  it('replaces sessionEnd wholesale when shapes differ', () => {
    const merged = mergeConfig<Example>(
      { port: 1, sessionEnd: { type: 'command', command: 'x' } },
      { port: 2, sessionEnd: { type: 'spawn', persona: 'p' } }
    );
    expect(merged.sessionEnd).toEqual({ type: 'spawn', persona: 'p' });
  });

  it('does not mutate inputs', () => {
    const defaults: Example = { port: 1 };
    const file: Example = { port: 2, host: 'h' };
    mergeConfig(defaults, file);
    expect(defaults).toEqual({ port: 1 });
    expect(file).toEqual({ port: 2, host: 'h' });
  });
});

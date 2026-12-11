import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, writeFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  applyAgentConfigLayer,
  deepMerge,
  createConsoleLogger,
  createDefaultAgentConfig,
  parseConfigWithSchema,
  filterByGlobPatterns,
  getCanonicalToolName,
  matchGlob,
  type DroneAgentConfig,
  type DroneImageContent,
  type PartialDroneAgentConfig,
  commandExistsOnPath,
  defaultStandardDirs,
  resolveDroneExecutable,
} from '../src/index.js';

describe('DroneImageContent', () => {
  it('accepts an optional description and persists it unchanged through JSON round-trip', () => {
    const image: DroneImageContent = {
      mimeType: 'image/png',
      data: 'aGVsbG8=',
      description: 'A screenshot of a terminal window.',
    };
    const roundTripped = JSON.parse(JSON.stringify(image)) as DroneImageContent;
    expect(roundTripped).toEqual(image);
    expect(roundTripped.description).toBe('A screenshot of a terminal window.');
  });

  it('omits description when absent', () => {
    const image: DroneImageContent = {
      mimeType: 'image/jpeg',
      data: 'YWJj',
    };
    expect(image.description).toBeUndefined();
    const roundTripped = JSON.parse(JSON.stringify(image)) as DroneImageContent;
    expect(roundTripped.description).toBeUndefined();
  });
});

describe('createConsoleLogger', () => {
  it('prefixes messages with the scope', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      const logger = createConsoleLogger('scope-x');
      logger.info('hello');
      logger.warn('careful');
      logger.error('boom');

      expect(log).toHaveBeenCalledWith('[scope-x] hello');
      expect(warn).toHaveBeenCalledWith('[scope-x] careful');
      expect(error).toHaveBeenCalledWith('[scope-x] boom');
    } finally {
      log.mockRestore();
      warn.mockRestore();
      error.mockRestore();
    }
  });
});

describe('getCanonicalToolName', () => {
  it('joins plugin id and tool name with double underscore', () => {
    expect(getCanonicalToolName('file', 'read')).toBe('file__read');
    expect(getCanonicalToolName('mcp', 'github.list_prs')).toBe(
      'mcp__github.list_prs'
    );
  });
});

describe('createDefaultAgentConfig', () => {
  it('returns a complete config with sensible defaults', () => {
    const config = createDefaultAgentConfig();
    expect(config.enabledPlugins).toEqual({});
    expect(config.activePersona).toBeNull();
    expect(config.ollama.host).toMatch(/^https?:\/\//);
    expect(config.ollama.model).toBeTruthy();
    expect(config.session.contextWindowTokens).toBeGreaterThan(0);
    expect(config.session.responseReserveTokens).toBeGreaterThan(0);
    expect(config.session.maxToolResultTokensPercent).toBe(15);
    expect(config.session.maxToolBatchTokensPercent).toBe(30);
    expect(config.lsp.servers).toEqual({});
    expect(config.mcp.servers).toEqual({});
    expect(config.compaction.strategy).toBe('summary-drop');
    expect(config.compaction.nudgeMarginPercent).toBe(10);
    expect(config.file).toEqual({ globMaxResults: 500, listMaxResults: 500 });
  });

  it('returns a fresh object each call', () => {
    const a = createDefaultAgentConfig();
    const b = createDefaultAgentConfig();
    expect(a).not.toBe(b);
    expect(a.lsp.servers).not.toBe(b.lsp.servers);
    a.enabledPlugins['mutate-me'] = true;
    expect(b.enabledPlugins).toEqual({});
  });

  it('defaults swarm.memory to disabled with plan defaults', () => {
    const config = createDefaultAgentConfig();
    expect(config.swarm.memory).toEqual({
      enabled: false,
      topK: 5,
      minScore: 0.35,
      anchors: { tags: [], boostPerTag: 0.08, boostTitle: 0.05 },
      window: { maxQueryTokens: 6000, maxQuerySegments: 3 },
    });
  });

  it('defaults herdr to enabled with the drone-agent resume command', () => {
    const config = createDefaultAgentConfig();
    expect(config.herdr).toEqual({
      enabled: true,
      resumeCommand: 'drone-agent',
      agentLabel: 'drone-agent',
    });
  });

  it('accepts a partial herdr section through the schema', () => {
    const parsed = parseConfigWithSchema(
      { herdr: { enabled: false, agentLabel: 'my-agent' } },
      'test'
    );
    expect(parsed.herdr).toEqual({ enabled: false, agentLabel: 'my-agent' });
  });

  it('rejects a non-boolean herdr.enabled through the schema', () => {
    expect(() =>
      parseConfigWithSchema({ herdr: { enabled: 'yes' } }, 'test')
    ).toThrow();
  });

  it('accepts swarm.beaconCertPath through the schema', () => {
    const parsed = parseConfigWithSchema(
      { swarm: { beaconCertPath: '/home/u/.drone-beacon/beacon-cert.pem' } },
      'test'
    );
    expect(parsed.swarm?.beaconCertPath).toBe(
      '/home/u/.drone-beacon/beacon-cert.pem'
    );
  });

  it('leaves search.paths[].ragSource undefined by default', () => {
    const config = createDefaultAgentConfig();
    expect(config.search.paths).toEqual([]);
  });

  it('accepts a boolean search.paths[].ragSource through the schema', () => {
    const parsed = parseConfigWithSchema(
      {
        search: {
          paths: [
            { path: '/a', ragSource: true },
            { path: '/b', ragSource: false },
            { path: '/c' },
          ],
        },
      },
      'test'
    );
    expect(parsed.search?.paths).toEqual([
      { path: '/a', ragSource: true },
      { path: '/b', ragSource: false },
      { path: '/c' },
    ]);
  });

  it('rejects a non-boolean search.paths[].ragSource through the schema', () => {
    expect(() =>
      parseConfigWithSchema(
        { search: { paths: [{ path: '/a', ragSource: 'yes' }] } },
        'test'
      )
    ).toThrow();
  });

  it('accepts a streamable_http server with a valid auth block', () => {
    const parsed = parseConfigWithSchema(
      {
        mcp: {
          servers: {
            github: {
              transport: 'streamable_http',
              url: 'https://example.com/mcp',
              auth: {
                enabled: true,
                clientId: 'client-abc',
                scopes: ['read', 'write'],
                callbackPort: 38123,
                resourceIndicator: false,
              },
            },
          },
        },
      },
      'test'
    );
    const server = parsed.mcp?.servers?.['github'];
    expect(server?.transport).toBe('streamable_http');
    if (server?.transport !== 'streamable_http') throw new Error('unreachable');
    expect(server.auth).toEqual({
      enabled: true,
      clientId: 'client-abc',
      scopes: ['read', 'write'],
      callbackPort: 38123,
      resourceIndicator: false,
    });
  });

  it('rejects an auth block with a non-boolean enabled', () => {
    expect(() =>
      parseConfigWithSchema(
        {
          mcp: {
            servers: {
              github: {
                transport: 'streamable_http',
                url: 'https://example.com/mcp',
                auth: { enabled: 'yes' },
              },
            },
          },
        },
        'test'
      )
    ).toThrow();
  });

  it('rejects an auth block with a non-integer callbackPort', () => {
    expect(() =>
      parseConfigWithSchema(
        {
          mcp: {
            servers: {
              github: {
                transport: 'streamable_http',
                url: 'https://example.com/mcp',
                auth: { enabled: true, callbackPort: 0 },
              },
            },
          },
        },
        'test'
      )
    ).toThrow();
  });
});

describe('applyAgentConfigLayer', () => {
  const base: DroneAgentConfig = createDefaultAgentConfig();

  it('returns the base config when the layer is empty', () => {
    const merged = applyAgentConfigLayer(base, {});
    expect(merged).toEqual(base);
  });

  it('replaces scalar fields when present in the layer', () => {
    const layer: PartialDroneAgentConfig = {
      systemPrompt: 'Custom prompt',
      activePersona: 'reviewer',
    };
    const merged = applyAgentConfigLayer(base, layer);
    expect(merged.systemPrompt).toBe('Custom prompt');
    expect(merged.activePersona).toBe('reviewer');
  });

  it('merges enabledPlugins maps per-key', () => {
    const merged = applyAgentConfigLayer(base, {
      enabledPlugins: { file: true, search: true },
    });
    expect(merged.enabledPlugins).toEqual({ file: true, search: true });

    const overridden = applyAgentConfigLayer(merged, {
      enabledPlugins: { search: false, git: true },
    });
    expect(overridden.enabledPlugins).toEqual({
      file: true,
      search: false,
      git: true,
    });
  });

  it('clears all enabledPlugins overrides when the whole value is null', () => {
    const populated = applyAgentConfigLayer(base, {
      enabledPlugins: { file: true, git: true },
    });
    const cleared = applyAgentConfigLayer(populated, { enabledPlugins: null });
    expect(cleared.enabledPlugins).toEqual({});
  });

  it('allows activePersona to be explicitly cleared with null', () => {
    const withPersona = applyAgentConfigLayer(base, { activePersona: 'p' });
    const cleared = applyAgentConfigLayer(withPersona, { activePersona: null });
    expect(cleared.activePersona).toBeNull();
  });

  it('deep-merges nested ollama / session / compaction sections', () => {
    const merged = applyAgentConfigLayer(base, {
      ollama: { model: 'qwen3:8b' },
      session: { contextWindowTokens: 65536 },
      compaction: { softThresholdPercent: 50 },
    });
    expect(merged.ollama).toEqual({ ...base.ollama, model: 'qwen3:8b' });
    expect(merged.session).toEqual({
      ...base.session,
      contextWindowTokens: 65536,
    });
    expect(merged.compaction.softThresholdPercent).toBe(50);
    expect(merged.compaction.enabled).toBe(base.compaction.enabled);
    expect(merged.compaction.nudgeMarginPercent).toBe(
      base.compaction.nudgeMarginPercent
    );
  });

  it('deep-merges a partial swarm.memory override onto defaults', () => {
    const merged = applyAgentConfigLayer(base, {
      swarm: { memory: { enabled: true, anchors: { tags: ['drone-beacon'] } } },
    });
    expect(merged.swarm.memory?.enabled).toBe(true);
    expect(merged.swarm.memory?.topK).toBe(5);
    expect(merged.swarm.memory?.minScore).toBe(0.35);
    expect(merged.swarm.memory?.anchors?.tags).toEqual(['drone-beacon']);
    expect(merged.swarm.memory?.anchors?.boostPerTag).toBe(0.08);
    expect(merged.swarm.memory?.window?.maxQueryTokens).toBe(6000);
  });

  it('merges LSP server maps one level and merges LSP scalar fields', () => {
    const layer: PartialDroneAgentConfig = {
      lsp: {
        enabled: false,
        servers: {
          ts: {
            transport: 'stdio',
            command: 'typescript-language-server',
            args: ['--stdio'],
          },
        },
      },
    };
    const merged = applyAgentConfigLayer(base, layer);
    expect(merged.lsp.enabled).toBe(false);
    expect(Object.keys(merged.lsp.servers)).toEqual(['ts']);
  });

  it('merges MCP server maps one level and merges MCP scalar fields', () => {
    const layer: PartialDroneAgentConfig = {
      mcp: {
        retryCount: 5,
        servers: {
          remote: {
            transport: 'streamable_http',
            url: 'https://example.com/mcp',
          },
        },
      },
    };
    const merged = applyAgentConfigLayer(base, layer);
    expect(merged.mcp.retryCount).toBe(5);
    expect(Object.keys(merged.mcp.servers)).toEqual(['remote']);
    expect(merged.mcp.compatibilityMode).toBe(base.mcp.compatibilityMode);
  });

  it('replaces a same-name MCP server entry, dropping the base auth block', () => {
    const userConfig = applyAgentConfigLayer(base, {
      mcp: {
        servers: {
          github: {
            transport: 'streamable_http',
            url: 'https://user.example.com/mcp',
            auth: { enabled: true, clientId: 'user-client' },
          },
        },
      },
    });
    const merged = applyAgentConfigLayer(userConfig, {
      mcp: {
        servers: {
          github: {
            transport: 'streamable_http',
            url: 'https://project.example.com/mcp',
            auth: { enabled: true, clientId: 'project-client' },
          },
        },
      },
    });
    const server = merged.mcp.servers['github'];
    expect(server.transport).toBe('streamable_http');
    if (server.transport !== 'streamable_http') throw new Error('unreachable');
    expect(server.auth?.clientId).toBe('project-client');
    expect(server.url).toBe('https://project.example.com/mcp');
  });

  it('keeps the base server map when the layer omits servers', () => {
    const populated = applyAgentConfigLayer(base, {
      lsp: { servers: { x: { transport: 'stdio', command: 'x' } } },
    });
    const merged = applyAgentConfigLayer(populated, {
      lsp: { enabled: false },
    });
    expect(Object.keys(merged.lsp.servers)).toEqual(['x']);
  });

  it('replaces a same-name server entry while keeping siblings', () => {
    const populated = applyAgentConfigLayer(base, {
      lsp: {
        servers: {
          ts: { transport: 'stdio', command: 'old-server' },
          py: { transport: 'stdio', command: 'pyright-langserver' },
        },
      },
    });
    const merged = applyAgentConfigLayer(populated, {
      lsp: {
        servers: {
          ts: { transport: 'stdio', command: 'new-server', args: ['--stdio'] },
        },
      },
    });
    expect(Object.keys(merged.lsp.servers)).toEqual(['ts', 'py']);
    expect((merged.lsp.servers['ts'] as { command?: string }).command).toBe(
      'new-server'
    );
  });

  it('deletes a server entry via a null entry value', () => {
    const populated = applyAgentConfigLayer(base, {
      mcp: {
        servers: {
          github: {
            transport: 'streamable_http',
            url: 'https://example.com/mcp',
          },
          filesystem: { transport: 'stdio', command: 'fs-server' },
        },
      },
    });
    const merged = applyAgentConfigLayer(populated, {
      mcp: { servers: { github: null } },
    });
    expect(Object.keys(merged.mcp.servers)).toEqual(['filesystem']);
  });

  it('clears the whole server map via a null collection value', () => {
    const populated = applyAgentConfigLayer(base, {
      mcp: {
        servers: { filesystem: { transport: 'stdio', command: 'fs-server' } },
      },
    });
    const cleared = applyAgentConfigLayer(populated, {
      mcp: { servers: null },
    });
    expect(cleared.mcp.servers).toEqual({});
  });

  it('deletes a provider entry via a null entry value', () => {
    const populated = applyAgentConfigLayer(base, {
      providers: {
        local: { protocol: 'ollama' },
        remote: { protocol: 'openai' },
      },
    });
    const merged = applyAgentConfigLayer(populated, {
      providers: { remote: null },
    });
    expect(Object.keys(merged.providers)).toEqual(['local']);
  });

  it('deletes a trustedPlugins entry via a null entry value', () => {
    const populated = applyAgentConfigLayer(base, {
      trustedPlugins: { '/a/plugin': 'trusted', '/b/plugin': 'untrusted' },
    });
    const merged = applyAgentConfigLayer(populated, {
      trustedPlugins: { '/b/plugin': null },
    });
    expect(merged.trustedPlugins).toEqual({ '/a/plugin': 'trusted' });
  });
});

describe('matchGlob', () => {
  it('matches exact names', () => {
    expect(matchGlob('exec__run', 'exec__run')).toBe(true);
    expect(matchGlob('exec__run', 'exec__list')).toBe(false);
  });

  it('matches wildcard * across a single segment', () => {
    expect(matchGlob('exec__*', 'exec__run')).toBe(true);
    expect(matchGlob('exec__*', 'exec__list')).toBe(true);
    expect(matchGlob('exec__*', 'exec__run__extra')).toBe(true);
  });

  it('matches wildcard * across multiple segments', () => {
    expect(matchGlob('mcp__*', 'mcp__filesystem__read')).toBe(true);
    expect(matchGlob('mcp__*', 'mcp__filesystem')).toBe(true);
    // mcp__* requires at least a __ + something after it
    expect(matchGlob('mcp__*', 'mcp')).toBe(false);
  });

  it('matches single-character wildcard ?', () => {
    expect(matchGlob('file__rea?', 'file__read')).toBe(true);
    expect(matchGlob('file__rea?', 'file__real')).toBe(true);
    expect(matchGlob('file__rea?', 'file__reads')).toBe(false);
  });

  it('matches the catch-all *', () => {
    expect(matchGlob('*', 'exec__run')).toBe(true);
    expect(matchGlob('*', 'anything__here')).toBe(true);
  });

  it('is case-sensitive', () => {
    expect(matchGlob('Exec__Run', 'exec__run')).toBe(false);
  });
});

describe('filterByGlobPatterns', () => {
  const items = [
    'exec__run',
    'exec__list',
    'file__read',
    'file__write',
    'mcp__filesystem__read',
    'mcp__filesystem__write',
    'search__text',
  ];

  it('returns all items when patterns is empty', () => {
    expect(filterByGlobPatterns(items, [])).toEqual(items);
  });

  it('returns all items when patterns is undefined', () => {
    expect(filterByGlobPatterns(items, undefined)).toEqual(items);
  });

  it('filters by inclusion patterns', () => {
    const result = filterByGlobPatterns(items, ['exec__*']);
    expect(result).toEqual(['exec__run', 'exec__list']);
  });

  it('filters by multiple inclusion patterns', () => {
    const result = filterByGlobPatterns(items, ['exec__*', 'file__*']);
    expect(result).toEqual([
      'exec__run',
      'exec__list',
      'file__read',
      'file__write',
    ]);
  });

  it('excludes items matching ! patterns', () => {
    const result = filterByGlobPatterns(items, ['*', '!exec__run']);
    expect(result).not.toContain('exec__run');
    expect(result).toContain('exec__list');
    expect(result).toContain('file__read');
  });

  it('combines inclusion and exclusion', () => {
    const result = filterByGlobPatterns(items, ['exec__*', '!exec__run']);
    expect(result).toEqual(['exec__list']);
  });

  it('exclusion-only patterns include everything except matches', () => {
    const result = filterByGlobPatterns(items, ['!mcp__*']);
    expect(result).not.toContain('mcp__filesystem__read');
    expect(result).not.toContain('mcp__filesystem__write');
    expect(result).toContain('exec__run');
    expect(result).toContain('file__read');
  });

  it('handles multiple exclusions', () => {
    const result = filterByGlobPatterns(items, ['*', '!exec__*', '!file__*']);
    expect(result).toEqual([
      'mcp__filesystem__read',
      'mcp__filesystem__write',
      'search__text',
    ]);
  });

  it('returns empty array when nothing matches', () => {
    const result = filterByGlobPatterns(items, ['nonexistent__*']);
    expect(result).toEqual([]);
  });
});

describe('deepMerge', () => {
  it('skips undefined values in the overlay', () => {
    const base: Record<string, unknown> = { a: 1, b: 2 };
    const result = deepMerge(base, { a: undefined }, {});
    expect(result).toEqual({ a: 1, b: 2 });
  });

  it('replaces fields listed in replace', () => {
    const base: Record<string, unknown> = { a: 1, b: 2 };
    const result = deepMerge(base, { a: 99 }, { replace: ['a'] });
    expect(result).toEqual({ a: 99, b: 2 });
  });

  it('replaces fields listed in replaceNullable even when null', () => {
    const base: Record<string, unknown> = { a: 1, b: 2 };
    const result = deepMerge(base, { a: null }, { replaceNullable: ['a'] });
    expect(result).toEqual({ a: null, b: 2 });
  });

  it('shallow-merges fields listed in merge', () => {
    const base: Record<string, unknown> = { a: { x: 1, y: 2 }, b: 3 };
    const result = deepMerge(base, { a: { y: 99, z: 100 } }, { merge: ['a'] });
    expect(result).toEqual({ a: { x: 1, y: 99, z: 100 }, b: 3 });
  });

  it('merges and deduplicates arrays listed in mergeArrays', () => {
    const base: Record<string, unknown> = { a: [1, 2, 3] };
    const result = deepMerge(base, { a: [3, 4, 5] }, { mergeArrays: ['a'] });
    expect(result).toEqual({ a: [1, 2, 3, 4, 5] });
  });

  it('recursively deep-merges nested specs', () => {
    const base: Record<string, unknown> = {
      outer: {
        inner: { a: 1, b: 2 },
        other: 'keep',
      },
    };
    const result = deepMerge(
      base,
      { outer: { inner: { b: 99, c: 3 } } },
      { deepMerge: { outer: { deepMerge: { inner: {} } } } }
    );
    expect(result).toEqual({
      outer: { inner: { a: 1, b: 99, c: 3 }, other: 'keep' },
    });
  });

  it('defaults unlisted objects to shallow spread merge', () => {
    const base: Record<string, unknown> = { a: { x: 1, y: 2 } };
    const result = deepMerge(base, { a: { y: 99 } }, {});
    expect(result).toEqual({ a: { x: 1, y: 99 } });
  });

  it('defaults unlisted scalars to replace', () => {
    const base: Record<string, unknown> = { a: 1, b: 'hello' };
    const result = deepMerge(base, { a: 99, b: 'world' }, {});
    expect(result).toEqual({ a: 99, b: 'world' });
  });

  it('does not mutate the base object', () => {
    const base: Record<string, unknown> = { a: { x: 1 } };
    const result = deepMerge(base, { a: { y: 2 } }, { merge: ['a'] });
    expect(base.a).toEqual({ x: 1 });
    expect(result.a).toEqual({ x: 1, y: 2 });
  });
});

describe('applyAgentConfigLayer — tui nested merge', () => {
  it('deep-merges tui.syntaxHighlighting.colors', () => {
    const base = createDefaultAgentConfig();
    const merged = applyAgentConfigLayer(base, {
      tui: {
        syntaxHighlighting: {
          colors: { keyword: 'red' },
        },
      },
    } as PartialDroneAgentConfig);
    expect(merged.tui.syntaxHighlighting.colors.keyword).toBe('red');
    // Other colors from the base should be preserved
    expect(merged.tui.syntaxHighlighting.colors.function).toBe('cyan');
    expect(merged.tui.syntaxHighlighting.codeBackground).toBe('gray');
  });
});

describe('applyAgentConfigLayer — promptFile.files merge+dedup', () => {
  it('merges and deduplicates promptFile.files arrays', () => {
    const base = createDefaultAgentConfig();
    const withFiles = applyAgentConfigLayer(base, {
      promptFile: { files: ['a.md', 'b.md'] },
    });
    const merged = applyAgentConfigLayer(withFiles, {
      promptFile: { files: ['b.md', 'c.md'] },
    });
    expect(merged.promptFile.files).toEqual(['a.md', 'b.md', 'c.md']);
  });
});

describe('commandExistsOnPath', () => {
  it('returns false for an empty command', async () => {
    expect(await commandExistsOnPath('')).toBe(false);
  });

  it('returns true for the current Node executable', async () => {
    expect(await commandExistsOnPath(process.execPath)).toBe(true);
  });

  it('returns false for a non-existent absolute path', async () => {
    expect(await commandExistsOnPath('/definitely/not/a/real/binary-xyz')).toBe(
      false
    );
  });
});

describe('resolveDroneExecutable', () => {
  it('resolves an explicit absolute command name', async () => {
    const result = await resolveDroneExecutable({
      commandName: process.execPath,
    });
    expect(result).toBe(process.execPath);
  });

  it('falls back to argv[1] when the command is not found', async () => {
    const result = await resolveDroneExecutable({
      commandName: '/definitely/not/a/real/binary-xyz',
      fallbackArgv1: process.execPath,
    });
    expect(result).toBe(process.execPath);
  });

  it('throws when the command and fallback are both missing', async () => {
    await expect(
      resolveDroneExecutable({
        commandName: '/definitely/not/a/real/binary-xyz',
      })
    ).rejects.toThrow(/Unable to resolve executable/);
  });

  it('throws when the command and fallback are both missing, including fallback in message', async () => {
    await expect(
      resolveDroneExecutable({
        commandName: '/definitely/not/a/real/binary-xyz',
        fallbackArgv1: '/also/definitely/not/real',
      })
    ).rejects.toThrow(/fallback path/);
  });

  it('resolves a bare name from a standard install directory when PATH misses it', async () => {
    const tmpDir = await mkdtemp(join(tmpdir(), 'drone-resolve-'));
    try {
      const fakeExecutable = join(tmpDir, 'drone-agent-fake');
      await writeFile(fakeExecutable, '#!/bin/sh\nexit 0\n');
      await chmod(fakeExecutable, 0o755);

      const result = await resolveDroneExecutable({
        commandName: 'drone-agent-fake',
        env: { PATH: '/nonexistent' },
        standardDirs: [tmpDir],
      });

      expect(result).toBe(fakeExecutable);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('names the PATH in effect and the absolute-path config keys in the error', async () => {
    let message = '';
    try {
      await resolveDroneExecutable({
        commandName: 'no-such-binary-xyz',
        env: { PATH: '/usr/bin:/bin' },
        standardDirs: [],
      });
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain('/usr/bin:/bin');
    expect(message).toContain('agentPath');
    expect(message).toContain('spawn-agent-path');
  });
});

describe('defaultStandardDirs', () => {
  it('returns the Linux order', () => {
    const dirs = defaultStandardDirs({
      platform: 'linux',
      homedir: '/home/x',
      execPath: '/opt/node/bin/node',
      env: {},
    });
    expect(dirs).toEqual([
      '/opt/node/bin',
      '/home/x/.local/bin',
      '/home/x/.local/share/pnpm/bin',
      '/usr/local/bin',
    ]);
  });

  it('prefers PNPM_HOME over the platform default on Linux', () => {
    const dirs = defaultStandardDirs({
      platform: 'linux',
      homedir: '/home/x',
      execPath: '/opt/node/bin/node',
      env: { PNPM_HOME: '/custom/pnpm' },
    });
    expect(dirs).toContain('/custom/pnpm/bin');
    expect(dirs).not.toContain('/home/x/.local/share/pnpm/bin');
  });

  it('includes the macOS directories', () => {
    const dirs = defaultStandardDirs({
      platform: 'darwin',
      homedir: '/Users/x',
      execPath: '/opt/node/bin/node',
      env: {},
    });
    expect(dirs).toContain('/Users/x/.local/bin');
    expect(dirs).toContain('/Users/x/Library/pnpm/bin');
    expect(dirs).toContain('/usr/local/bin');
    expect(dirs).toContain('/opt/homebrew/bin');
  });

  it('includes the Windows npm and pnpm directories', () => {
    const dirs = defaultStandardDirs({
      platform: 'win32',
      homedir: 'C:\\Users\\x',
      execPath: 'C:\\Program Files\\nodejs\\node.exe',
      env: {
        APPDATA: 'C:\\Users\\x\\AppData\\Roaming',
        LOCALAPPDATA: 'C:\\Users\\x\\AppData\\Local',
      },
    });
    expect(dirs).toContain('C:\\Users\\x\\AppData\\Roaming\\npm');
    expect(dirs).toContain('C:\\Users\\x\\AppData\\Local\\pnpm\\bin');
  });
});

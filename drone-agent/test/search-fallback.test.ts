import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createDefaultAgentConfig,
  toToolResultContent,
  type DronePluginRegistration,
  type DronePromptFragment,
} from 'drone-core';
import { silentLogger } from './helpers.js';

// Force the `grep` fallback by making ripgrep undetectable. The suite normally
// runs with `rg` on PATH, so the fallback branch is otherwise never exercised —
// and it is the branch that could not express a path-bearing glob.
vi.mock('../src/shared/exec-async.js', async () => {
  const actual = await vi.importActual<
    typeof import('../src/shared/exec-async.js')
  >('../src/shared/exec-async.js');
  return {
    ...actual,
    execFileAsync: async (
      command: string,
      args: string[],
      options?: { cwd?: string; maxBuffer?: number; timeoutMs?: number }
    ) => {
      if (command === 'which') {
        throw Object.assign(new Error('which: not found'), { code: 1 });
      }
      return actual.execFileAsync(command, args, options);
    },
  };
});

const { searchPlugin } = await import('../src/plugins/search/index.js');

function captureRegistration(): {
  registration: DronePluginRegistration;
  tools: Map<
    string,
    { execute: (input: Record<string, unknown>) => Promise<string> }
  >;
} {
  const tools = new Map<
    string,
    { execute: (input: Record<string, unknown>) => Promise<string> }
  >();
  const fragments = new Map<string, DronePromptFragment>();
  const registration: DronePluginRegistration = {
    logger: silentLogger(),
    getConfig: () => createDefaultAgentConfig(),
    registerTool: tool => {
      tools.set(tool.name, {
        execute: async (input: Record<string, unknown>) =>
          toToolResultContent(await tool.execute(input)),
      });
    },
    registerPromptFragment: fragment => {
      fragments.set(fragment.key, fragment);
    },
    registerHelp: () => {},
    registerSlashCommand: () => {},
    registerWorkflow: () => {},
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    listMountedTools: () => [],
    emitEvent: () => {},
    hooks: {
      onPluginsLoaded: () => {},
      onSessionStart: () => {},
      onBeforePrompt: () => {},
      onAfterToolCall: () => {},
      onConversationEvent: () => {},
      onSessionClear: () => {},
      onSessionRecycle: () => {},
      onShutdown: () => {},
      onSessionSafetyTrimWillRun: () => {},
      onSessionSafetyTrimApplied: () => {},
    },
    offer: () => {},
    request: <T>() => undefined as T | undefined,
    runWorkflow: async () => ({ toolResult: '{}' }),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
  };
  return { registration, tools };
}

type TextResult = {
  resultCount: number;
  results: { file: string; line: number }[];
};

async function runText(input: Record<string, unknown>): Promise<TextResult> {
  const { registration, tools } = captureRegistration();
  await searchPlugin.register(registration);
  const text = tools.get('text')?.execute;
  expect(text).toBeDefined();
  return JSON.parse(await text!(input)) as TextResult;
}

describe('search plugin — grep fallback (ripgrep unavailable)', () => {
  it('matches a directory-bearing glob, like the ripgrep path does', async () => {
    const searchRoot = await mkdtemp(path.join(tmpdir(), 'drone-search-fb-'));
    await mkdir(path.join(searchRoot, 'sub', 'dir'), { recursive: true });
    await writeFile(
      path.join(searchRoot, 'sub', 'dir', 'x.ts'),
      'const needle_glob_xyz = 1;\n',
      'utf-8'
    );

    try {
      const result = await runText({
        pattern: 'needle_glob_xyz',
        path: searchRoot,
        glob: 'sub/dir/**/*.ts',
      });

      expect(result.resultCount).toBe(1);
      expect(result.results[0]?.line).toBe(1);
      expect(result.results[0]?.file).toBe(
        path.join(searchRoot, 'sub', 'dir', 'x.ts')
      );
    } finally {
      await rm(searchRoot, { recursive: true, force: true });
    }
  });

  it('matches a slashless glob at any depth, like the ripgrep path does', async () => {
    const searchRoot = await mkdtemp(path.join(tmpdir(), 'drone-search-fb-'));
    await mkdir(path.join(searchRoot, 'deep', 'nested'), { recursive: true });
    await writeFile(
      path.join(searchRoot, 'deep', 'nested', 'y.ts'),
      'const needle_depth_xyz = 1;\n',
      'utf-8'
    );

    try {
      const result = await runText({
        pattern: 'needle_depth_xyz',
        path: searchRoot,
        glob: '*.ts',
      });

      expect(result.resultCount).toBe(1);
      expect(result.results[0]?.file).toBe(
        path.join(searchRoot, 'deep', 'nested', 'y.ts')
      );
    } finally {
      await rm(searchRoot, { recursive: true, force: true });
    }
  });

  it('reports zero, not an error, when the glob matches no file', async () => {
    const searchRoot = await mkdtemp(path.join(tmpdir(), 'drone-search-fb-'));
    await writeFile(
      path.join(searchRoot, 'a.txt'),
      'needle_none_xyz\n',
      'utf-8'
    );

    try {
      const result = await runText({
        pattern: 'needle_none_xyz',
        path: searchRoot,
        glob: 'sub/**/*.ts',
      });

      expect(result.resultCount).toBe(0);
      expect(result.results).toEqual([]);
    } finally {
      await rm(searchRoot, { recursive: true, force: true });
    }
  });
});

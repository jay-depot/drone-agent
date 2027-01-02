/**
 * Project-root-aware LSP server tests.
 *
 * Covers the pure root-discovery helpers (`resolveProjectRoot`, `isUnder`)
 * and the ServerManager behavior that consumes them: a project-oriented
 * server roots at the nearest marker above the file it serves, a file with
 * no marker starts nothing, two projects yield two isolated runtimes, and an
 * ambient server is unchanged.
 */

import { describe, expect, it } from 'vitest';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  createServerManager,
  type ServerManager,
} from '../src/plugins/lsp/server.js';
import {
  resolveProjectRoot,
  isUnder,
} from '../src/plugins/lsp/server/helpers.js';
import { startFakeLspServer } from './lsp-fake-server.js';
import type { DroneLspConfig } from 'drone-core';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FAKE_SERVER = path.join(__dirname, 'lsp-fake-server.mjs');

function silentLogger(warns: string[] = []) {
  return {
    info: () => {},
    warn: (message: string) => {
      warns.push(message);
    },
    error: () => {},
  };
}

function makeLspConfig(
  overrides: Partial<DroneLspConfig> = {}
): DroneLspConfig {
  return {
    enabled: true,
    diagnosticTokenBudget: 500,
    requestTimeoutMs: 5000,
    preferExternal: false,
    autoInstall: false,
    preinstall: false,
    servers: {},
    ...overrides,
  };
}

/** A configured typescript server pointing at the wire-level fake server. */
function typescriptServerConfig(scenarioPath: string) {
  return {
    transport: 'stdio' as const,
    language: 'typescript',
    command: process.execPath,
    args: [FAKE_SERVER, scenarioPath],
    fileExtensions: ['.ts'],
  };
}

async function readInitializeParams(
  scenarioDir: string
): Promise<Array<{ pid: number; params: Record<string, unknown> }>> {
  const raw = await readFile(
    path.join(scenarioDir, 'initialize-params.jsonl'),
    'utf8'
  );
  return raw
    .split('\n')
    .filter(line => line.trim().length > 0)
    .map(line => JSON.parse(line));
}

describe('resolveProjectRoot', () => {
  it('returns the start directory when it holds a marker', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lsp-root-'));
    try {
      await writeFile(path.join(dir, 'tsconfig.json'), '{}');
      const root = await resolveProjectRoot(dir, ['tsconfig.json']);
      expect(root).toBe(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('walks up to the nearest ancestor holding a marker', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lsp-root-'));
    try {
      await writeFile(path.join(dir, 'package.json'), '{}');
      const nested = path.join(dir, 'packages', 'app', 'src');
      await mkdir(nested, { recursive: true });
      const root = await resolveProjectRoot(nested, ['package.json']);
      expect(root).toBe(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns undefined when no marker exists up to the filesystem root', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lsp-root-'));
    try {
      await mkdir(path.join(dir, 'deep', 'nested'), { recursive: true });
      const root = await resolveProjectRoot(path.join(dir, 'deep', 'nested'), [
        'definitely-not-a-marker-xyz.json',
      ]);
      expect(root).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('matches any of several patterns', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lsp-root-'));
    try {
      await writeFile(path.join(dir, 'pyproject.toml'), '');
      const root = await resolveProjectRoot(dir, [
        'tsconfig.json',
        'pyproject.toml',
      ]);
      expect(root).toBe(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('returns undefined for an empty marker list', async () => {
    const dir = await mkdtemp(path.join(tmpdir(), 'lsp-root-'));
    try {
      expect(await resolveProjectRoot(dir, [])).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
});

describe('isUnder', () => {
  it('treats a path as under itself', () => {
    expect(isUnder('/a/b', '/a/b')).toBe(true);
  });

  it('accepts a descendant', () => {
    expect(isUnder('/a/b/c', '/a/b')).toBe(true);
  });

  it('rejects a sibling and a parent', () => {
    expect(isUnder('/a/c', '/a/b')).toBe(false);
    expect(isUnder('/a', '/a/b')).toBe(false);
  });

  it('rejects a shared string prefix that is not a path boundary', () => {
    expect(isUnder('/a/bc', '/a/b')).toBe(false);
  });
});

describe('ServerManager project-root awareness (integration)', () => {
  it('roots a project-oriented server at the nearest marker above the file', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'lsp-ws-'));
    const project = await mkdtemp(path.join(tmpdir(), 'lsp-proj-'));
    const fake = await startFakeLspServer({
      respondToInitialize: true,
      recordInitialize: true,
      results: { 'textDocument/documentSymbol': [] },
    });
    try {
      await fake.waitForReady();
      await writeFile(
        path.join(project, 'tsconfig.json'),
        '{"compilerOptions":{}}'
      );
      const srcDir = path.join(project, 'src');
      await mkdir(srcDir, { recursive: true });
      const file = path.join(srcDir, 'a.ts');
      await writeFile(file, 'export const a = 1;\n');

      const manager = createServerManager({
        workspaceRoot: workspace,
        lspConfig: makeLspConfig({
          servers: {
            typescript: typescriptServerConfig(
              path.join(fake.scenarioDir, 'scenario.json')
            ),
          },
        }),
        logger: silentLogger(),
      });
      await manager.initialize();

      const runtime = await manager.requireRuntimeForFile(file);
      expect(runtime.root).toBe(project);
      expect(runtime.serverId).toBe('typescript');

      const params = await readInitializeParams(fake.scenarioDir);
      expect(params).toHaveLength(1);
      expect(params[0]?.params.rootUri).toBe(pathToFileURL(project).href);
      expect(
        (params[0]?.params.workspaceFolders as Array<{ uri: string }>)[0]?.uri
      ).toBe(pathToFileURL(project).href);

      await manager.shutdown();
    } finally {
      await fake.stop();
      await rm(workspace, { recursive: true, force: true });
      await rm(project, { recursive: true, force: true });
    }
  });

  it('refuses to start a project-oriented server when no marker exists', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'lsp-ws-'));
    const fake = await startFakeLspServer({
      respondToInitialize: true,
      results: {},
    });
    try {
      await fake.waitForReady();
      const file = path.join(workspace, 'orphan.ts');
      await writeFile(file, 'export const a = 1;\n');

      const warns: string[] = [];
      const manager = createServerManager({
        workspaceRoot: workspace,
        lspConfig: makeLspConfig({
          servers: {
            typescript: typescriptServerConfig(
              path.join(fake.scenarioDir, 'scenario.json')
            ),
          },
        }),
        logger: silentLogger(warns),
      });
      await manager.initialize();

      await expect(manager.requireRuntimeForFile(file)).rejects.toThrow(
        /No LSP project root found/
      );
      expect(warns.some(w => /no project root found/.test(w))).toBe(true);
      expect(manager.getServerStates()).toHaveLength(0);

      await manager.shutdown();
    } finally {
      await fake.stop();
      await rm(workspace, { recursive: true, force: true });
    }
  });

  it('serves two projects with two isolated runtimes', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'lsp-ws-'));
    const projectA = await mkdtemp(path.join(tmpdir(), 'lsp-a-'));
    const projectB = await mkdtemp(path.join(tmpdir(), 'lsp-b-'));
    const fake = await startFakeLspServer({
      respondToInitialize: true,
      recordInitialize: true,
      results: { 'textDocument/documentSymbol': [] },
    });
    try {
      await fake.waitForReady();
      await writeFile(path.join(projectA, 'tsconfig.json'), '{}');
      await writeFile(path.join(projectB, 'tsconfig.json'), '{}');
      const fileA = path.join(projectA, 'a.ts');
      const fileB = path.join(projectB, 'b.ts');
      await writeFile(fileA, 'export const a = 1;\n');
      await writeFile(fileB, 'export const b = 1;\n');

      const manager: ServerManager = createServerManager({
        workspaceRoot: workspace,
        lspConfig: makeLspConfig({
          servers: {
            typescript: typescriptServerConfig(
              path.join(fake.scenarioDir, 'scenario.json')
            ),
          },
        }),
        logger: silentLogger(),
      });
      await manager.initialize();

      const runtimeA = await manager.requireRuntimeForFile(fileA);
      const runtimeB = await manager.requireRuntimeForFile(fileB);
      expect(runtimeA.root).toBe(projectA);
      expect(runtimeB.root).toBe(projectB);
      expect(runtimeA).not.toBe(runtimeB);

      // A file resolves to the runtime rooted above it, not the other one.
      expect(manager.findRuntimeForFile(fileA)).toBe(runtimeA);
      expect(manager.findRuntimeForFile(fileB)).toBe(runtimeB);
      expect(manager.getServerStates()).toHaveLength(2);

      await manager.shutdown();
    } finally {
      await fake.stop();
      await rm(workspace, { recursive: true, force: true });
      await rm(projectA, { recursive: true, force: true });
      await rm(projectB, { recursive: true, force: true });
    }
  });

  it('leaves ambient servers rooted at the workspace (unchanged)', async () => {
    const workspace = await mkdtemp(path.join(tmpdir(), 'lsp-ws-'));
    const fake = await startFakeLspServer({
      respondToInitialize: true,
      results: {},
    });
    try {
      await fake.waitForReady();
      const file = path.join(workspace, 'notes.toml');
      await writeFile(file, 'a = 1\n');

      const manager = createServerManager({
        workspaceRoot: workspace,
        lspConfig: makeLspConfig({
          servers: {
            toml: {
              transport: 'stdio',
              language: 'toml',
              command: process.execPath,
              args: [FAKE_SERVER, path.join(fake.scenarioDir, 'scenario.json')],
              fileExtensions: ['.toml'],
            },
          },
        }),
        logger: silentLogger(),
      });
      await manager.initialize();

      const runtime = await manager.requireRuntimeForFile(file);
      expect(runtime.root).toBe(workspace);
      expect(runtime.projectOriented).toBe(false);
      expect(runtime.serverId).toBe('toml');

      await manager.shutdown();
    } finally {
      await fake.stop();
      await rm(workspace, { recursive: true, force: true });
    }
  });
});

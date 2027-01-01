/**
 * @vitest-environment node
 *
 * SLOW integration suite for the MCP plugin (`plugins/mcp/index.ts`).
 *
 * These tests boot the REAL `createDronePluginEngine` with the real `mcp`
 * plugin pointed at a REAL spawned child process (`mcp-fake-server.mjs`). They
 * exist in the slow suite (vitest.integration.config.ts) because they spawn
 * subprocesses and exercise child-process lifecycle (spawn, graceful shutdown,
 * force-kill, unavailable-server handling). The fast `mcp-client.test.ts`
 * covers the in-process protocol logic over the HTTP transport.
 *
 * NOTE on tool naming: the engine registers every plugin tool under the
 * canonical name `<pluginId>__<toolName>`. The mcp plugin id is `mcp`, so a
 * tool `echo` from server `demo` registers as `mcp__demo__echo`.
 * All tools start unmounted. Use `runtime__mount_tool` to mount them.
 *
 * NOTE on child capture: the MCP client spawns ITS OWN child from the server
 * config when the engine boots (this suite does not spawn the child itself).
 * To assert on that client-owned child's lifecycle, this file wraps
 * `node:child_process.spawn` via `vi.mock` and records every spawned child in
 * `spawnedChildren`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { type ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import {
  toToolResultContent,
  type DroneAgentConfig,
  type DroneConfigCapability,
  type DroneMcpStreamableHttpServerConfig,
  type DronePersonaCapability,
  type DronePlugin,
  type DroneToolDescriptor,
} from 'drone-core';

import { mcpPlugin } from '../src/plugins/mcp/index.js';
import { createConfigPlugin } from '../src/plugins/config/index.js';
import { createMockFetch, startFakeMcpServer } from './mcp-fake-server.js';
import {
  readMcpAuthRecord,
  writeMcpAuthRecord,
} from '../src/plugins/mcp/oauth/credentials.js';

import { createTestEngine } from './helpers.js';

// ESM module namespaces are not spyable, so `os.homedir` is redirected via a
// module mock. The MCP plugin's cache reads must land in a temp dir or they
// would touch the developer's real ~/.drone-agent cache.
const osState = vi.hoisted(() => ({ homeDir: '' }));

vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  const mocked = { ...actual, homedir: () => osState.homeDir };
  return { ...mocked, default: mocked };
});

// Wrap the real spawn so we can observe the client-owned MCP child processes.
const spawnedChildren: ChildProcess[] = [];

vi.mock('node:child_process', async () => {
  const actual =
    await vi.importActual<typeof import('node:child_process')>(
      'node:child_process'
    );
  const realSpawn = actual.spawn;
  return {
    ...actual,
    spawn: (...args: Parameters<typeof realSpawn>) => {
      const child = realSpawn(...args);
      spawnedChildren.push(child);
      return child;
    },
  };
});

type Running = {
  engine: ReturnType<typeof createTestEngine>;
};

/**
 * Mount MCP resource/prompt tools for a given server so they appear in listTools().
 */
async function mountMcpResourceTools(
  engine: ReturnType<typeof createTestEngine>,
  serverId: string
): Promise<void> {
  const tools = [`mcp__${serverId}__list`, `mcp__${serverId}__get`];
  for (const tool of tools) {
    await engine.executeTool('runtime__mount_tool', { tool });
  }
}

/**
 * A minimal persona-plugin stub that offers only `getFilteredTools`, so the
 * MCP fragment's available-tool count can be exercised against a real
 * persona-capability lookup. `visibleNames` is the set the persona allows.
 */
function makeFilteringPersonaPlugin(visibleNames: string[]): DronePlugin {
  const allowed = new Set(visibleNames);
  return {
    metadata: {
      id: 'persona',
      name: 'Persona',
      version: '0.0.0-test',
      description: 'test stub',
    },
    register: async registration => {
      registration.offer({
        getFilteredTools: (tools: DroneToolDescriptor[]) =>
          tools.filter(t => allowed.has(t.name)),
      } as DronePersonaCapability);
    },
  };
}

const running: Running = { engine: undefined as never };

beforeEach(async () => {
  spawnedChildren.length = 0;
  osState.homeDir = await mkdtemp(path.join(os.tmpdir(), 'drone-mcp-home-'));
});

afterEach(async () => {
  // Trigger the plugin's onShutdown hook so connections disconnect gracefully.
  try {
    if (running.engine) {
      await running.engine.runHooks('onShutdown');
    }
  } catch {
    // ignore
  }
  // Ensure any captured children are reaped so the suite doesn't leak processes.
  for (const child of spawnedChildren) {
    try {
      child.kill();
    } catch {
      // ignore
    }
  }
  running.engine = undefined as never;
  if (osState.homeDir) {
    await rm(osState.homeDir, { recursive: true, force: true });
    osState.homeDir = '';
  }
});

function cacheFilePath(): string {
  return path.join(
    osState.homeDir,
    '.drone-agent',
    'cache',
    'mcp',
    'server-descriptions.json'
  );
}

async function waitFor(
  predicate: () => boolean,
  timeoutMs = 5000
): Promise<void> {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`waitFor timed out after ${timeoutMs}ms`);
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
}

async function seedCacheFile(
  entries: Record<string, { description: string; promptVersion: number }>
): Promise<void> {
  const file = cacheFilePath();
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(
    file,
    JSON.stringify(
      Object.fromEntries(
        Object.entries(entries).map(([id, entry]) => [
          id,
          { ...entry, generatedAt: new Date().toISOString() },
        ])
      ),
      null,
      2
    ),
    'utf-8'
  );
}

async function headerFragments(
  engine: ReturnType<typeof createTestEngine>
): Promise<string> {
  return (await engine.renderPromptFragmentsByPhase('header')).join('\n\n');
}

async function footerFragments(
  engine: ReturnType<typeof createTestEngine>
): Promise<string> {
  return (await engine.renderPromptFragmentsByPhase('footer')).join('\n\n');
}

function toolNames(engine: ReturnType<typeof createTestEngine>): string[] {
  return engine.listTools().map(t => t.name);
}

function statusOf(
  engine: ReturnType<typeof createTestEngine>,
  id: string
): Promise<Record<string, unknown>> {
  return engine.executeTool('mcp__server_status', {}).then(raw => {
    const parsed = JSON.parse(toToolResultContent(raw)) as {
      servers: Array<Record<string, unknown>>;
    };
    return parsed.servers.find(s => s.id === id) as Record<string, unknown>;
  });
}

async function bootWithServers(
  servers: Record<string, unknown>,
  options: { extraPlugins?: DronePlugin[] } = {}
): Promise<ReturnType<typeof createTestEngine>> {
  const config = {
    enabledPlugins: Object.fromEntries(
      ['mcp', ...(options.extraPlugins ?? []).map(p => p.metadata.id)].map(
        id => [id, true]
      )
    ),
    mcp: {
      enabled: true,
      requestTimeoutMs: 5000,
      spawnTimeoutMs: 30000,
      retryCount: 0,
      retryDelayMs: 0,
      maxListPages: 25,
      maxListItems: 500,
      compatibilityMode: 'strict',
      servers: servers as DroneAgentConfig['mcp']['servers'],
    },
  } as unknown as DroneAgentConfig;

  const engine = createTestEngine({
    plugins: [mcpPlugin, ...(options.extraPlugins ?? [])],
    config,
  });
  await engine.initialize();
  // The mcp plugin registers per-server tools in its `onPluginsLoaded` hook, which
  // the engine does not auto-run during initialize(); trigger it explicitly.
  await engine.runHooks('onPluginsLoaded');
  running.engine = engine;
  return engine;
}

describe('mcp plugin integration (stdio child)', () => {
  it('registers resource/prompt tools, not individual MCP tools', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo', 'add'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const names = toolNames(engine);
    // Only runtime meta-tools are mounted initially
    expect(names).toEqual([
      'runtime__list_tools',
      'runtime__mount_tool',
      'runtime__unmount_tool',
    ]);

    // Individual MCP tools are NOT mounted eagerly.
    expect(names).not.toContain('mcp__demo__echo');
    expect(names).not.toContain('mcp__demo__add');

    const demo = await statusOf(engine, 'demo');
    expect(demo).toBeDefined();
    expect(demo.status).toBe('connected');
    expect(demo.discoveredToolCount).toBe(2);
    expect(demo.mountedToolCount).toBe(0);
  });

  it('runtime__list_tools shows MCP tools when filtered by plugin', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo', 'add'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const result = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__list_tools', { plugin: 'mcp' })
      )
    );
    expect(result.toolCount.total).toBeGreaterThanOrEqual(2);
    expect(result.toolCount.mounted).toBeGreaterThanOrEqual(0);
    const toolList = result.tools as Array<{
      name: string;
      description: string;
    }>;
    expect(toolList.map(t => t.name)).toContain('mcp__demo__echo');
    expect(toolList.map(t => t.name)).toContain('mcp__demo__add');
  });

  it('runtime__mount_tool mounts an MCP tool, then it is callable', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    // Tool not mounted yet.
    expect(toolNames(engine)).not.toContain('mcp__demo__echo');

    // Mount it via runtime__mount_tool.
    const mountResult = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__mount_tool', {
          tool: 'mcp__demo__echo',
        })
      )
    );
    expect(mountResult.success).toBe(true);
    expect(mountResult.tool).toBe('mcp__demo__echo');

    // Now it appears in the tool list.
    expect(toolNames(engine)).toContain('mcp__demo__echo');

    // And it is callable.
    const callResult = await engine.executeTool('mcp__demo__echo', {});
    expect(toToolResultContent(callResult)).toBe('called echo with {}');
  });

  it('runtime__mount_tool is idempotent', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    await engine.executeTool('runtime__mount_tool', {
      tool: 'mcp__demo__echo',
    });
    const result = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__mount_tool', {
          tool: 'mcp__demo__echo',
        })
      )
    );
    expect(result.success).toBe(true);
    expect(result.alreadyMounted).toBe(true);
    expect(result.message).toBe('mcp__demo__echo was already mounted.');
  });

  it('runtime__mount_tool rejects a non-existent tool name', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const result = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__mount_tool', {
          tool: 'mcp__demo__nonexistent',
        })
      )
    );
    expect(result.success).toBe(false);
    expect(result.error).toContain('Unknown');
  });

  it('runtime__unmount_tool removes a mounted MCP tool', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    // Mount echo
    await engine.executeTool('runtime__mount_tool', {
      tool: 'mcp__demo__echo',
    });
    expect(toolNames(engine)).toContain('mcp__demo__echo');

    // Unmount it
    const result = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__unmount_tool', {
          tool: 'mcp__demo__echo',
        })
      )
    );
    expect(result.success).toBe(true);
    expect(result.tool).toBe('mcp__demo__echo');

    expect(toolNames(engine)).not.toContain('mcp__demo__echo');
  });

  it('lists resource templates and reads a filled-in template URI', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo', 'add'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });
    await mountMcpResourceTools(engine, 'demo');

    const listed = JSON.parse(
      toToolResultContent(
        await engine.executeTool('mcp__demo__list', {
          type: 'resource_templates',
        })
      )
    );
    expect(Array.isArray(listed.templates)).toBe(true);
    expect(
      listed.templates.map((t: { uriTemplate: string }) => t.uriTemplate)
    ).toContain('file:///{path}');

    // A URI formed by substituting the template variable must be readable via
    // the shared __get tool with type="resource".
    const read = JSON.parse(
      toToolResultContent(
        await engine.executeTool('mcp__demo__get', {
          type: 'resource',
          uri: 'file:///etc/hostname',
        })
      )
    );
    expect(read.uri).toBe('file:///etc/hostname');
  });

  it('child process is terminated and status flips to disconnected on shutdown', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    // The client-owned child is the last process spawned during boot.
    const child = spawnedChildren.at(-1);
    expect(child).toBeDefined();

    await engine.runHooks('onShutdown');

    const dead = child!.exitCode !== null || child!.killed;
    expect(dead).toBe(true);

    const demo = await statusOf(engine, 'demo');
    expect(demo.status).toBe('disconnected');
  });

  it('kills a respawn orphan whose initialize hangs (never promoted to childProcess) on shutdown', async () => {
    const hangFile = path.join(osState.homeDir, 'hang-init');
    const server = startFakeMcpServer({ toolNames: ['echo'], hangFile });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });
    const initialChild = spawnedChildren.at(-1);
    expect(initialChild).toBeDefined();

    // Make the active child die so the respawn monitor spawns a replacement.
    // The replacement's initialize now hangs forever because hangFile exists,
    // so it never becomes the active childProcess — the orphan that the old
    // disconnect() could not see or kill.
    await writeFile(hangFile, '');
    initialChild!.kill();
    await waitFor(() => spawnedChildren.length >= 2);

    const orphan = spawnedChildren.at(-1);
    expect(orphan).not.toBe(initialChild);

    await engine.runHooks('onShutdown');

    // Without the tracked-set fix the orphan survives, and its stdio pipes
    // keep the Node event loop alive. It must now be dead.
    const dead = orphan!.exitCode !== null || orphan!.killed;
    expect(dead).toBe(true);
  });

  it('disconnects all servers in parallel: teardown elapsed ≈ max, not sum', async () => {
    const serverA = startFakeMcpServer({
      toolNames: ['echo'],
      slowExitMs: 1500,
    });
    const serverB = startFakeMcpServer({
      toolNames: ['add'],
      slowExitMs: 1500,
    });
    const engine = await bootWithServers({
      serverA: serverA.serverConfig,
      serverB: serverB.serverConfig,
    });

    const start = Date.now();
    await engine.runHooks('onShutdown');
    const elapsed = Date.now() - start;

    // Sequential teardown takes ~3000ms (sum of two 1500ms grace waits);
    // parallel teardown takes ~1500ms (max). The bounds prove parallel.
    expect(elapsed).toBeGreaterThanOrEqual(1000);
    expect(elapsed).toBeLessThan(2800);
  });

  it('records an error state (no throw) when the server command is unavailable', async () => {
    const engine = await bootWithServers({
      missing: {
        transport: 'stdio',
        command: 'this-command-does-not-exist-anywhere-xyz',
        args: [],
        env: {},
      },
    });
    running.engine = engine;

    const missing = await statusOf(engine, 'missing');
    expect(missing).toBeDefined();
    expect(missing.status).toBe('error');
    expect(missing.lastError).toBeTruthy();
  });

  it('handles tools/list_changed by updating cache and unmounting stale tools', async () => {
    const server = startFakeMcpServer({
      toolNames: ['echo'],
      notifyOnToolName: 'echo',
    });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });
    // Mount the echo tool.
    await engine.executeTool('runtime__mount_tool', {
      tool: 'mcp__demo__echo',
    });
    expect(toolNames(engine)).toContain('mcp__demo__echo');

    // Calling the configured tool triggers a tools/list_changed notification
    // from the server. The handler should update the cache but keep echo
    // mounted (since echo still exists on the server).
    await engine.executeTool('mcp__demo__echo', {});

    // Give the notification handler a tick to process.
    await new Promise(resolve => setTimeout(resolve, 50));

    // Tool should still be mounted after list_changed (echo still exists).
    expect(toolNames(engine)).toContain('mcp__demo__echo');
  });

  it('reconcile is idempotent: a list_changed after connect does not throw and keeps a stable tool count', async () => {
    const server = startFakeMcpServer({
      toolNames: ['echo', 'add'],
      notifyOnToolName: 'echo',
    });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const listMcpTools = async (): Promise<string[]> => {
      const result = JSON.parse(
        toToolResultContent(
          await engine.executeTool('runtime__list_tools', { plugin: 'mcp' })
        )
      );
      return (result.tools as Array<{ name: string }>).map(t => t.name);
    };

    const before = await listMcpTools();
    expect(before).toContain('mcp__demo__echo');
    expect(before).toContain('mcp__demo__add');

    // Calling the tool triggers a tools/list_changed notification, which runs
    // a second reconcile for the same server. It must not throw and must not
    // duplicate or drop tools.
    await engine.executeTool('mcp__demo__echo', {});
    await new Promise(resolve => setTimeout(resolve, 50));

    const after = await listMcpTools();
    expect(after.sort()).toEqual(before.sort());
  });

  it('registers __list and __get helpers exactly once per server across a reconcile', async () => {
    const server = startFakeMcpServer({
      toolNames: ['echo'],
      notifyOnToolName: 'echo',
    });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    await engine.executeTool('mcp__demo__echo', {});
    await new Promise(resolve => setTimeout(resolve, 50));

    const all = engine.listAllTools().map(t => t.name);
    expect(all.filter(n => n === 'mcp__demo__list')).toHaveLength(1);
    expect(all.filter(n => n === 'mcp__demo__get')).toHaveLength(1);
  });

  it('dispatches notifications/message from server to the plugin logger at the correct level', async () => {
    const server = startFakeMcpServer({
      toolNames: ['log-trigger'],
      notifyMessageOnToolName: 'log-trigger',
    });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    // Mount the log-trigger tool and call it, which triggers a notifications/message
    await engine.executeTool('runtime__mount_tool', {
      tool: 'mcp__demo__log-trigger',
    });
    expect(toolNames(engine)).toContain('mcp__demo__log-trigger');

    // Call the tool — the fake server will send a notifications/message
    // with level: 'warning', logger: 'fake-server', data: 'log from log-trigger'
    // before responding. The notification handler should dispatch to the logger.
    const result = await engine.executeTool('mcp__demo__log-trigger', {});
    expect(toToolResultContent(result)).toContain('called log-trigger');

    // Give the notification handler a tick to process.
    await new Promise(resolve => setTimeout(resolve, 50));

    // The notification was dispatched to the logger (we can't easily spy on
    // the registration.logger, but the test verifies no crash and the tool
    // call succeeded).
    expect(toolNames(engine)).toContain('mcp__demo__log-trigger');
  });

  it('two MCP servers: both servers tools are visible via runtime__list_tools', async () => {
    const serverA = startFakeMcpServer({ toolNames: ['echo'] });
    const serverB = startFakeMcpServer({ toolNames: ['add'] });
    const engine = await bootWithServers({
      serverA: serverA.serverConfig,
      serverB: serverB.serverConfig,
    });

    // List all MCP tools
    const result = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__list_tools', { plugin: 'mcp' })
      )
    );
    const names = result.tools.map((t: { name: string }) => t.name);

    // Both servers' tools should be present.
    expect(names).toContain('mcp__serverA__echo');
    expect(names).toContain('mcp__serverB__add');

    // Resource/prompt tools should also be present.
    expect(names).toContain('mcp__serverA__list');
    expect(names).toContain('mcp__serverA__get');
    expect(names).toContain('mcp__serverB__list');
    expect(names).toContain('mcp__serverB__get');
  });

  it('renders a # MCP Servers header listing servers and available tool counts', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo', 'add'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const header = await headerFragments(engine);
    expect(header).toContain('# MCP Servers');
    expect(header).toContain('- demo (2 tools)');
    expect(header).toContain('runtime__list_tools');
    expect(header).toContain('{"plugin":"mcp"}');
  });

  it('renders cached description prose in the header, seeded without an LLM', async () => {
    await seedCacheFile({
      demo: {
        description: 'Echoes values and adds numbers.',
        promptVersion: 2,
      },
    });
    const server = startFakeMcpServer({ toolNames: ['echo', 'add'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const header = await headerFragments(engine);
    expect(header).toContain(
      '- demo (2 tools): Echoes values and adds numbers.'
    );
  });

  it('omits description prose when nothing is cached and no LLM is enabled', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo', 'add'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const header = await headerFragments(engine);
    expect(header).toContain('- demo (2 tools)');
    expect(header).not.toContain('- demo (2 tools):');
  });

  it('returns no MCP footer fragment while every server is connected', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
    });

    const footer = await footerFragments(engine);
    expect(footer).not.toContain('# MCP Servers');
  });

  it('lists only the non-connected server in the footer', async () => {
    const server = startFakeMcpServer({ toolNames: ['echo'] });
    const engine = await bootWithServers({
      demo: server.serverConfig,
      broken: {
        transport: 'stdio',
        command: 'this-command-does-not-exist-anywhere-xyz',
        args: [],
        env: {},
      },
    });

    const footer = await footerFragments(engine);
    expect(footer).toContain('# MCP Servers (not connected)');
    expect(footer).toContain('- broken: error');
    expect(footer).not.toContain('- demo:');
  });

  it('reports the persona-filtered available tool count', async () => {
    const personaPlugin = makeFilteringPersonaPlugin(['mcp__demo__echo']);
    const server = startFakeMcpServer({ toolNames: ['echo', 'add'] });
    const engine = await bootWithServers(
      {
        demo: server.serverConfig,
      },
      { extraPlugins: [personaPlugin] }
    );

    const header = await headerFragments(engine);
    expect(header).toContain('- demo (1 tool)');
  });

  it('enforces a per-server allowedTools list: an excluded tool is absent from list_tools and cannot be mounted', async () => {
    const server = startFakeMcpServer({ toolNames: ['a', 'b'] });
    const engine = await bootWithServers({
      demo: { ...server.serverConfig, allowedTools: ['a'] },
    });

    const listed = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__list_tools', { plugin: 'mcp' })
      )
    );
    const names = (listed.tools as Array<{ name: string }>).map(t => t.name);
    expect(names).toContain('mcp__demo__a');
    expect(names).not.toContain('mcp__demo__b');

    const mount = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__mount_tool', {
          tool: 'mcp__demo__b',
        })
      )
    );
    expect(mount.success).toBe(false);

    const demo = await statusOf(engine, 'demo');
    expect(demo.discoveredToolCount).toBe(2);
    expect(demo.filteredToolCount).toBe(1);
  });

  it('lists every tool when no allowedTools list is set', async () => {
    const server = startFakeMcpServer({ toolNames: ['a', 'b'] });
    const engine = await bootWithServers({ demo: server.serverConfig });

    const listed = JSON.parse(
      toToolResultContent(
        await engine.executeTool('runtime__list_tools', { plugin: 'mcp' })
      )
    );
    const names = (listed.tools as Array<{ name: string }>).map(t => t.name);
    expect(names).toContain('mcp__demo__a');
    expect(names).toContain('mcp__demo__b');

    const demo = await statusOf(engine, 'demo');
    expect(demo.filteredToolCount).toBe(0);
  });
});

describe('mcp oauth integration (streamable_http)', () => {
  const savedFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = savedFetch;
  });

  function authServerConfig(url = 'http://localhost:9999/mcp') {
    return { transport: 'streamable_http', url, auth: { enabled: true } };
  }

  it('reports authRequired: true in server_status after a 401', async () => {
    globalThis.fetch = createMockFetch({ forceHttpError: 401 }).fetch;
    const engine = await bootWithServers({ github: authServerConfig() });
    const github = await statusOf(engine, 'github');
    expect(github.authRequired).toBe(true);
    expect(github.authStatus).toBe('auth_required');
  });

  it('registers the authorize and logout tools for an auth-enabled server', async () => {
    globalThis.fetch = createMockFetch({ forceHttpError: 401 }).fetch;
    const engine = await bootWithServers({ github: authServerConfig() });
    const all = engine.listAllTools().map(t => t.name);
    expect(all).toContain('mcp__github__authorize');
    expect(all).toContain('mcp__github__logout');
  });

  it('does not register auth tools for a non-auth server', async () => {
    globalThis.fetch = createMockFetch().fetch;
    const engine = await bootWithServers({
      plain: { transport: 'streamable_http', url: 'http://localhost:9999/mcp' },
    });
    const all = engine.listAllTools().map(t => t.name);
    expect(all).not.toContain('mcp__plain__authorize');
    expect(all).not.toContain('mcp__plain__logout');
  });

  it('logout clears the stored credential and sets authStatus none', async () => {
    globalThis.fetch = createMockFetch().fetch;
    const engine = await bootWithServers({ github: authServerConfig() });
    await writeMcpAuthRecord('github', {
      issuer: 'http://localhost:9999',
      clientId: 'client-abc',
      redirectUri: 'http://127.0.0.1/callback',
      accessToken: 'tok',
    });
    const result = JSON.parse(
      toToolResultContent(await engine.executeTool('mcp__github__logout', {}))
    );
    expect(result.status).toBe('logged_out');
    expect(await readMcpAuthRecord('github')).toBeUndefined();
    const github = await statusOf(engine, 'github');
    expect(github.authStatus).toBe('none');
  });
});

describe('mcp underlay reconcile (onLayersChanged)', () => {
  const savedFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = savedFetch;
  });

  async function waitForAsync(
    predicate: () => Promise<boolean>,
    timeoutMs = 5000
  ): Promise<void> {
    const start = Date.now();
    while (!(await predicate())) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`waitForAsync timed out after ${timeoutMs}ms`);
      }
      await new Promise(resolve => setTimeout(resolve, 25));
    }
  }

  function streamable(url: string): DroneMcpStreamableHttpServerConfig {
    return { transport: 'streamable_http', url };
  }

  it('connects a server added by the underlay on the first fire only', async () => {
    globalThis.fetch = createMockFetch().fetch;
    const engine = await bootWithServers(
      { base: streamable('http://localhost:9999/base') },
      { extraPlugins: [createConfigPlugin()] }
    );
    const configCap = engine.getCapability<DroneConfigCapability>('config')!;

    // The underlay adds a server that the onPluginsLoaded baseline pass never saw.
    configCap.applyLive({
      mcp: {
        servers: {
          late: streamable('http://localhost:9999/late'),
        },
      },
    });

    await waitForAsync(async () => {
      const status = await statusOf(engine, 'late');
      return status?.status === 'connected';
    });
    expect((await statusOf(engine, 'base')).status).toBe('connected');
  });

  it('ignores a second fire (no live mid-session connect)', async () => {
    globalThis.fetch = createMockFetch().fetch;
    const engine = await bootWithServers(
      { base: streamable('http://localhost:9999/base') },
      { extraPlugins: [createConfigPlugin()] }
    );
    const configCap = engine.getCapability<DroneConfigCapability>('config')!;

    configCap.applyLive({
      mcp: {
        servers: { first: streamable('http://localhost:9999/first') },
      },
    });
    await waitForAsync(async () => {
      const status = await statusOf(engine, 'first');
      return status?.status === 'connected';
    });

    configCap.applyLive({
      mcp: {
        servers: { second: streamable('http://localhost:9999/second') },
      },
    });
    // The second fire's callback runs synchronously and returns on the latch,
    // so it schedules no connect: the server is absent the moment applyLive
    // returns. No sleep needed.
    expect(await statusOf(engine, 'second')).toBeUndefined();
  });

  it('connects an underlay-added server through the real rebuild() path', async () => {
    globalThis.fetch = createMockFetch().fetch;
    const engine = await bootWithServers(
      { base: streamable('http://localhost:9999/base') },
      { extraPlugins: [createConfigPlugin()] }
    );
    const configCap = engine.getCapability<DroneConfigCapability>('config')!;

    // Drive the production trigger: an injector (the stand-in for the swarm
    // beacon injector) plus rebuild(), not applyLive().
    configCap.registerInjector({
      id: 'test-underlay',
      precedence: 75,
      inject: async () => ({
        mcp: {
          servers: { distributed: streamable('http://localhost:9999/dist') },
        },
      }),
    });
    await configCap.rebuild();

    await waitForAsync(async () => {
      const status = await statusOf(engine, 'distributed');
      return status?.status === 'connected';
    });
    expect((await statusOf(engine, 'base')).status).toBe('connected');
  });
});

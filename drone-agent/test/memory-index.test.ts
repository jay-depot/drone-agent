import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import {
  createDefaultAgentConfig,
  toToolResultContent,
  type DronePluginHooks,
  type DronePluginRegistration,
  type DronePromptFragment,
  type DroneToolDefinition,
  type DroneWorkflow,
} from 'drone-core';
import { memoryPlugin } from '../src/plugins/memory/index.js';
import type { DroneMemoryCapability } from '../src/plugins/memory/types.js';
import {
  createMemoryEntry,
  resolveMemoryDir,
  writeMemoryEntry,
} from '../src/plugins/memory/store.js';

/**
 * Map each hook name to an array of its registration callback type, so a
 * mock registration's captured hooks type-check with real callbacks instead
 * of forcing them through `(...args: unknown[]) => unknown`.
 */
type CapturedHooks = {
  [K in keyof DronePluginHooks]: Array<Parameters<DronePluginHooks[K]>[0]>;
};

/**
 * Build a mock registration that tools and hooks can call.
 * Captures offers, tools, prompt fragments, help, workflows, hooks.
 */
function createMockRegistration(): {
  registration: DronePluginRegistration;
  captured: {
    capabilities: Map<string, unknown>;
    tools: { name: string; execute: DroneToolDefinition['execute'] }[];
    prompts: { key: string; phase: string }[];
    help: string[];
    workflows: DroneWorkflow[];
    hooks: CapturedHooks;
  };
  logger: {
    info: ReturnType<typeof vi.fn>;
    warn: ReturnType<typeof vi.fn>;
    error: ReturnType<typeof vi.fn>;
  };
} {
  const logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  };

  const captured = {
    capabilities: new Map<string, unknown>(),
    tools: [] as { name: string; execute: DroneToolDefinition['execute'] }[],
    prompts: [] as {
      key: string;
      phase: string;
      render: () => Promise<string | false>;
    }[],
    help: [] as string[],
    workflows: [] as DroneWorkflow[],
    hooks: {
      onPluginsLoaded: [] as CapturedHooks['onPluginsLoaded'],
      onSessionStart: [] as CapturedHooks['onSessionStart'],
      onBeforePrompt: [] as CapturedHooks['onBeforePrompt'],
      onAfterToolCall: [] as CapturedHooks['onAfterToolCall'],
      onConversationEvent: [] as CapturedHooks['onConversationEvent'],
      onSessionClear: [] as CapturedHooks['onSessionClear'],
      onSessionRecycle: [] as CapturedHooks['onSessionRecycle'],
      onShutdown: [] as CapturedHooks['onShutdown'],
      onSessionSafetyTrimWillRun:
        [] as CapturedHooks['onSessionSafetyTrimWillRun'],
      onSessionSafetyTrimApplied:
        [] as CapturedHooks['onSessionSafetyTrimApplied'],
    },
  };

  const registration: DronePluginRegistration = {
    logger,
    getConfig: () => createDefaultAgentConfig(),
    registerTool: tool => {
      captured.tools.push(tool);
    },
    registerPromptFragment: fragment => {
      captured.prompts.push(fragment);
    },
    registerHelp: help => {
      captured.help.push(help);
    },
    registerSlashCommand: () => {},
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    listMountedTools: () => [],
    emitEvent: () => {},
    registerWorkflow: workflow => {
      captured.workflows.push(workflow);
    },
    hooks: {
      onPluginsLoaded: cb => captured.hooks.onPluginsLoaded.push(cb),
      onSessionStart: cb => captured.hooks.onSessionStart.push(cb),
      onBeforePrompt: cb => captured.hooks.onBeforePrompt.push(cb),
      onAfterToolCall: cb => captured.hooks.onAfterToolCall.push(cb),
      onConversationEvent: cb => captured.hooks.onConversationEvent.push(cb),
      onSessionClear: cb => captured.hooks.onSessionClear.push(cb),
      onSessionRecycle: () => {},
      onShutdown: cb => captured.hooks.onShutdown.push(cb),
      onSessionSafetyTrimWillRun: cb =>
        captured.hooks.onSessionSafetyTrimWillRun.push(cb),
      onSessionSafetyTrimApplied: cb =>
        captured.hooks.onSessionSafetyTrimApplied.push(cb),
    },
    offer: <T>(capability: T) => {
      captured.capabilities.set('memory', capability);
    },
    request: <T>() => undefined as T | undefined,
    runWorkflow: async () => ({ toolResult: '{}' }),
    getCliFlags: () => ({}),
    requestElicitation: () => undefined,
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
  };

  return { registration, captured, logger };
}

describe('memoryPlugin', () => {
  // Use a temp directory instead of process.cwd() to avoid deleting
  // real project memories during test runs.
  let tmpDir: string;
  let originalCwd: string;

  beforeEach(async () => {
    originalCwd = process.cwd();
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'drone-memory-test-'));
    // Ensure .drone-agent directory exists for the memory plugin
    await mkdir(path.join(tmpDir, '.drone-agent'), { recursive: true });
    process.chdir(tmpDir);
  });

  afterEach(async () => {
    process.chdir(originalCwd);
    await rm(tmpDir, { recursive: true, force: true });
  });

  it('has correct metadata', () => {
    expect(memoryPlugin.metadata.id).toBe('memory');
    expect(memoryPlugin.metadata.name).toBe('Memory');
    expect(memoryPlugin.metadata.defaultEnabled).toBe(false);
  });

  it('registers tools, prompt fragment, and capability', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    // Tools
    const toolNames = captured.tools.map(t => t.name);
    expect(toolNames).toContain('manage');
    expect(toolNames).toContain('browse');
    expect(new Set(toolNames).size).toBe(toolNames.length); // no duplicates

    // Prompt fragment
    expect(captured.prompts).toHaveLength(1);
    expect(captured.prompts[0].key).toBe('memory');
    expect(captured.prompts[0].phase).toBe('header');

    // Capability
    expect(captured.capabilities.has('memory')).toBe(true);
    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    expect(cap).toBeDefined();
    expect(typeof cap.store).toBe('function');
    expect(typeof cap.recall).toBe('function');
    expect(typeof cap.list).toBe('function');
    expect(typeof cap.search).toBe('function');
    expect(typeof cap.delete).toBe('function');
    expect(typeof cap.edit).toBe('function');

    // Help
    expect(captured.help.length).toBeGreaterThan(0);
    expect(captured.help[0]).toContain('Memory');
  });

  it('registers hooks: onPluginsLoaded', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    expect(captured.hooks.onPluginsLoaded).toHaveLength(1);
    expect(captured.hooks.onShutdown).toHaveLength(0); // no more auto-save
    expect(captured.hooks.onBeforePrompt).toHaveLength(0); // prompt fragment, not hook
  });

  it('offers a working DroneMemoryCapability', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;

    // store and recall
    const stored = await cap.store('test-key', 'hello world', ['test-tag']);
    expect(stored.key).toBe('test-key');
    expect(stored.tags).toEqual(['test-tag']);

    const recalled = await cap.recall('test-key');
    expect(recalled).not.toBeNull();
    expect(recalled!.value).toBe('hello world');

    // list
    const list = await cap.list();
    expect(list.length).toBeGreaterThanOrEqual(1);

    // search
    const searchResults = await cap.search('test-tag');
    expect(searchResults.length).toBeGreaterThanOrEqual(1);

    // delete
    const deleted = await cap.delete('test-key');
    expect(deleted).toBe(true);

    const afterDelete = await cap.recall('test-key');
    expect(afterDelete).toBeNull();
  });

  it('manage tool returns proper error for missing keys', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    const result = await manageTool.execute({
      action: 'recall',
      key: 'nonexistent',
    });
    const parsed = JSON.parse(toToolResultContent(result));
    expect(parsed.entry).toBeNull();
  });

  it('manage tool rejects omitted key with friendly error', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    await expect(manageTool.execute({ action: 'recall' })).rejects.toThrow(
      /requires a non-empty key/
    );
  });

  it('manage tool rejects mistyped key with friendly error', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    await expect(
      manageTool.execute({ action: 'recall', key: 42 })
    ).rejects.toThrow(/requires a non-empty key/);
  });

  it('manage tool rejects unknown action', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    await expect(
      manageTool.execute({ action: 'bogus', key: 'k' })
    ).rejects.toThrow(/action must be store, recall, edit, or delete/);
  });

  it('browse tool rejects unknown action', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const browseTool = captured.tools.find(t => t.name === 'browse')!;
    await expect(browseTool.execute({ action: 'bogus' })).rejects.toThrow(
      /action must be list or search/
    );
  });
  it('browse tool with list action accepts optional prefix', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('session:abc', '1');
    await cap.store('session:xyz', '2');

    const browseTool = captured.tools.find(t => t.name === 'browse')!;
    const result = await browseTool.execute({
      action: 'list',
      prefix: 'session:',
    });
    const parsed = JSON.parse(toToolResultContent(result));
    expect(parsed.count).toBe(2);
  });

  it('prompt fragment renders when memories exist', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('fact-1', 'hello');

    const fragment = captured.prompts[0] as DronePromptFragment;
    const rendered = await fragment.render();
    expect(typeof rendered).toBe('string');
    expect(rendered).toContain('Project Memories');
    expect(rendered).toContain('fact-1');
  });

  it('edit tool patches the entry body with a diff', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('greeting', 'hello world');

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    const result = await manageTool.execute({
      action: 'edit',
      key: 'greeting',
      diff: '-hello world\n+hello there',
    });
    const parsed = JSON.parse(toToolResultContent(result));
    expect(parsed.success).toBe(true);
    expect(parsed.key).toBe('greeting');
    expect(parsed.summary).toMatchObject({ additions: 1, deletions: 1 });

    const recalled = await cap.recall('greeting');
    expect(recalled!.value).toBe('hello there');
  });

  it('edit tool replaces tags without touching the body', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('tagged', 'body text', ['old']);

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    const result = await manageTool.execute({
      action: 'edit',
      key: 'tagged',
      tags: ['new', 'extra'],
    });
    const parsed = JSON.parse(toToolResultContent(result));
    expect(parsed.success).toBe(true);
    expect(parsed.tags).toEqual(['new', 'extra']);

    const recalled = await cap.recall('tagged');
    expect(recalled!.value).toBe('body text');
    expect(recalled!.tags).toEqual(['new', 'extra']);
  });

  it('edit preserves createdAt and bumps updatedAt', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    const created = await cap.store('stamped', 'v1');

    const edited = await cap.edit('stamped', () => ({ value: 'v2' }));
    expect(edited).not.toBeNull();
    expect(edited!.createdAt).toBe(created.createdAt);
    expect(new Date(edited!.updatedAt).getTime()).toBeGreaterThanOrEqual(
      new Date(created.updatedAt).getTime()
    );
  });

  it('edit returns null for a missing entry', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    const edited = await cap.edit('does-not-exist', () => ({ value: 'x' }));
    expect(edited).toBeNull();
  });

  it('edit tool reports a missing entry', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    const result = await manageTool.execute({
      action: 'edit',
      key: 'nope',
      diff: '-a\n+b',
    });
    const parsed = JSON.parse(toToolResultContent(result));
    expect(parsed.entry).toBeNull();
  });

  it('edit tool rejects a call with neither diff nor tags', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    await expect(
      manageTool.execute({ action: 'edit', key: 'k' })
    ).rejects.toThrow(/requires a diff and\/or tags/);
  });

  it('edit tool reports a non-matching diff and writes nothing', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('stable', 'unchanged body');

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    const result = await manageTool.execute({
      action: 'edit',
      key: 'stable',
      diff: '-this line is not present\n+nor is this',
    });
    const parsed = JSON.parse(toToolResultContent(result));
    expect(parsed.success).toBe(false);
    expect(parsed.error).toContain('no hunks applied');
    expect(parsed.error).toContain('memory__manage');

    const recalled = await cap.recall('stable');
    expect(recalled!.value).toBe('unchanged body');
  });

  it('edit tool reports partial:true with diff + summary when one hunk fails', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('partial', 'alpha\nbeta\ngamma');

    const manageTool = captured.tools.find(t => t.name === 'manage')!;
    const result = await manageTool.execute({
      action: 'edit',
      key: 'partial',
      diff: [
        '@@ -1,1 +1,1 @@',
        '-alpha',
        '+ALPHA',
        '@@ -99,1 +99,1 @@',
        '-nonexistent_line',
        '+other',
      ].join('\n'),
    });
    const parsed = JSON.parse(toToolResultContent(result));
    expect(parsed.success).toBe(true);
    expect(parsed.partial).toBe(true);
    expect(parsed.appliedHunks).toBe(1);
    expect(parsed.failedHunks).toBe(1);
    expect(parsed.diff).toBeDefined();
    expect(parsed.summary).toBeDefined();
    expect(parsed.key).toBe('partial');
    expect(parsed.error).toContain('failed to apply');

    // The write landed: the successful hunk is on disk.
    const recalled = await cap.recall('partial');
    expect(recalled!.value).toContain('ALPHA');
    expect(recalled!.value).toContain('beta');
  });

  it('serializes concurrent edits to the same key', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('counter', '0');

    // Each edit reads-modifies-writes. Without the per-key lock the later
    // write would clobber the earlier one; serialized, both apply.
    const order: string[] = [];
    await Promise.all([
      cap.edit('counter', entry => {
        order.push('a');
        return { value: `${entry.value}a` };
      }),
      cap.edit('counter', entry => {
        order.push('b');
        return { value: `${entry.value}b` };
      }),
    ]);

    expect(order).toEqual(['a', 'b']);
    const recalled = await cap.recall('counter');
    expect(recalled!.value).toBe('0ab');
  });

  it('reads a disk change made by another writer instead of a stale copy', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('drift', 'first body');

    const memoryDir = resolveMemoryDir(process.cwd());
    await writeMemoryEntry(
      memoryDir,
      createMemoryEntry('drift', 'second body')
    );

    const recalled = await cap.recall('drift');
    expect(recalled!.value).toBe('second body');
  });

  it('edits the on-disk body, not a copy held from an earlier read', async () => {
    const { registration, captured } = createMockRegistration();
    await memoryPlugin.register(registration);

    const cap = captured.capabilities.get('memory') as DroneMemoryCapability;
    await cap.store('drift', 'first body');
    await cap.recall('drift');

    const memoryDir = resolveMemoryDir(process.cwd());
    await writeMemoryEntry(
      memoryDir,
      createMemoryEntry('drift', 'second body')
    );

    const edited = await cap.edit('drift', entry => ({
      value: `${entry.value}!`,
    }));
    expect(edited!.value).toBe('second body!');
  });
});

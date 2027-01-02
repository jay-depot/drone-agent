/**
 * @vitest-environment node
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createDefaultAgentConfig,
  toToolResultContent,
  type DronePlugin,
} from 'drone-core';

import { createTestEngine, createTestPlugin, silentLogger } from './helpers.js';
import { bootstrapPlugin } from '../src/plugins/bootstrap/index.js';
import { createConfigPlugin } from '../src/plugins/config/index.js';
import { loadBootstrapContent } from '../src/plugins/bootstrap/loader.js';

const initialCwd = process.cwd();

function makeEngine() {
  const config = createDefaultAgentConfig();
  config.enabledPlugins = { bootstrap: true };
  return createTestEngine({
    plugins: [bootstrapPlugin],
    config,
    logger: silentLogger(),
  });
}

describe('bootstrap plugin', () => {
  it('lists all 18 content items', async () => {
    const engine = makeEngine();
    await engine.initialize();
    const raw = await engine.executeTool('bootstrap__list', {});
    const parsed = JSON.parse(toToolResultContent(raw));
    expect(parsed.count).toBe(18);
    expect(parsed.items).toHaveLength(18);
    expect(parsed.items.map((i: { id: string }) => i.id)).toContain('overview');
  });

  it('filters the list by kind "playbook"', async () => {
    const engine = makeEngine();
    await engine.initialize();
    const raw = await engine.executeTool('bootstrap__list', {
      kind: 'playbook',
    });
    const parsed = JSON.parse(toToolResultContent(raw));
    expect(parsed.count).toBe(7);
    expect(
      parsed.items.every((i: { kind: string }) => i.kind === 'playbook')
    ).toBe(true);
  });

  it('reads an item with its metadata and body', async () => {
    const engine = makeEngine();
    await engine.initialize();
    const raw = await engine.executeTool('bootstrap__read', { id: 'overview' });
    const parsed = JSON.parse(toToolResultContent(raw));
    expect(parsed.id).toBe('overview');
    expect(parsed.kind).toBe('reference');
    expect(parsed.title).toBe('What drone-agent is');
    expect(typeof parsed.description).toBe('string');
    expect(typeof parsed.body).toBe('string');
    expect(parsed.body.length).toBeGreaterThan(0);
  });

  it('throws on a bad id and names the available ids', async () => {
    const engine = makeEngine();
    await engine.initialize();
    await expect(
      engine.executeTool('bootstrap__read', { id: 'no-such-item' })
    ).rejects.toThrow(/Unknown bootstrap item/);
    await expect(
      engine.executeTool('bootstrap__read', { id: 'no-such-item' })
    ).rejects.toThrow(/overview/);
  });

  it('renders the # Bootstrap header fragment without templates', async () => {
    const engine = makeEngine();
    await engine.initialize();
    const fragments = await engine.renderPromptFragmentsByPhase('header');
    const text = fragments.join('\n\n');
    expect(text).toContain('# Bootstrap');
    expect(text).toContain('overview');
    expect(text).not.toContain('template-session-end-ingest');
    expect(text).not.toContain('template-catch-up-ingest');
  });

  it('warns and serves no items when the content directory is absent', async () => {
    const emptyDir = await mkdtemp(path.join(os.tmpdir(), 'bootstrap-empty-'));
    const previous = process.env['BOOTSTRAP_CONTENT_PATH'];
    process.env['BOOTSTRAP_CONTENT_PATH'] = emptyDir;
    try {
      const warnings: string[] = [];
      const content = await loadBootstrapContent({
        info: () => {},
        warn: (message: string) => warnings.push(message),
      });
      expect(content.items).toEqual([]);
      expect(content.available()).toEqual([]);
      expect(warnings.join('\n')).toMatch(/content was not found/);
      await expect(content.read('overview')).rejects.toThrow(/not found/);
    } finally {
      if (previous === undefined) {
        delete process.env['BOOTSTRAP_CONTENT_PATH'];
      } else {
        process.env['BOOTSTRAP_CONTENT_PATH'] = previous;
      }
      await rm(emptyDir, { recursive: true, force: true });
    }
  });

  describe('bootstrap__enable_plugin', () => {
    let homeDir: string;
    let projectDir: string;

    beforeEach(async () => {
      homeDir = await mkdtemp(path.join(os.tmpdir(), 'bootstrap-home-'));
      projectDir = await mkdtemp(path.join(os.tmpdir(), 'bootstrap-project-'));
      vi.spyOn(os, 'homedir').mockImplementation(() => homeDir);
      process.chdir(projectDir);
    });

    afterEach(async () => {
      process.chdir(initialCwd);
      vi.restoreAllMocks();
      await rm(homeDir, { recursive: true, force: true });
      await rm(projectDir, { recursive: true, force: true });
    });

    function configPath(): string {
      return path.join(projectDir, '.drone-agent', 'config.json');
    }

    function toolPlugin(
      id: string,
      dependencies?: { id: string }[]
    ): DronePlugin {
      return createTestPlugin({
        id,
        defaultEnabled: false,
        dependencies,
        tools: [
          {
            name: 'ping',
            description: `${id} ping`,
            inputSchema: { type: 'object', additionalProperties: false },
            execute: async () => 'pong',
          },
        ],
      });
    }

    function makeEnableEngine(extra: DronePlugin[] = []) {
      const config = createDefaultAgentConfig();
      config.enabledPlugins = { bootstrap: true };
      return createTestEngine({
        plugins: [createConfigPlugin(), bootstrapPlugin, ...extra],
        config,
        logger: silentLogger(),
      });
    }

    it('is registered and reachable', async () => {
      const engine = makeEnableEngine();
      await engine.initialize();
      expect(engine.listAllTools().map(t => t.name)).toContain(
        'bootstrap__enable_plugin'
      );
    });

    it('enables a disabled plugin and reports it', async () => {
      const engine = makeEnableEngine([toolPlugin('git')]);
      await engine.initialize();
      expect(engine.getTool('git__ping')).toBeUndefined();

      const raw = await engine.executeTool('bootstrap__enable_plugin', {
        ids: ['git'],
      });
      const parsed = JSON.parse(toToolResultContent(raw));
      expect(parsed.enabledNow).toEqual(['git']);
      expect(engine.getTool('git__ping')).toBeDefined();
    });

    it('enables the whole required dependency closure in one call', async () => {
      const engine = makeEnableEngine([
        toolPlugin('inner'),
        toolPlugin('mid', [{ id: 'inner' }]),
        toolPlugin('outer', [{ id: 'mid' }]),
      ]);
      await engine.initialize();

      const raw = await engine.executeTool('bootstrap__enable_plugin', {
        ids: ['outer'],
      });
      const parsed = JSON.parse(toToolResultContent(raw));
      expect(parsed.enabledNow).toEqual(['inner', 'mid', 'outer']);
      expect(engine.getTool('inner__ping')).toBeDefined();
      expect(engine.getTool('mid__ping')).toBeDefined();
      expect(engine.getTool('outer__ping')).toBeDefined();
    });

    it('persists the whole closure when persist is true', async () => {
      const engine = makeEnableEngine([
        toolPlugin('inner'),
        toolPlugin('mid', [{ id: 'inner' }]),
        toolPlugin('outer', [{ id: 'mid' }]),
      ]);
      await engine.initialize();

      const raw = await engine.executeTool('bootstrap__enable_plugin', {
        ids: ['outer'],
        persist: true,
        scope: 'project',
      });
      const parsed = JSON.parse(toToolResultContent(raw));
      expect(parsed.persisted).toEqual(['inner', 'mid', 'outer']);

      const written = JSON.parse(await readFile(configPath(), 'utf-8'));
      expect(written.enabledPlugins).toMatchObject({
        inner: true,
        mid: true,
        outer: true,
      });
    });

    it('does not write config when persist is absent', async () => {
      const engine = makeEnableEngine([toolPlugin('git')]);
      await engine.initialize();

      await engine.executeTool('bootstrap__enable_plugin', { ids: ['git'] });
      await expect(readFile(configPath(), 'utf-8')).rejects.toThrow(/ENOENT/);
    });

    it('includes a mount reminder when a plugin was newly enabled', async () => {
      const engine = makeEnableEngine([toolPlugin('git')]);
      await engine.initialize();

      const raw = await engine.executeTool('bootstrap__enable_plugin', {
        ids: ['git'],
      });
      const parsed = JSON.parse(toToolResultContent(raw));
      expect(parsed.reminder).toMatch(/runtime__mount_tool/);
    });

    it('throws on an unknown plugin id and names it', async () => {
      const engine = makeEnableEngine();
      await engine.initialize();
      await expect(
        engine.executeTool('bootstrap__enable_plugin', { ids: ['no-such'] })
      ).rejects.toThrow(/no-such/);
    });
  });
});

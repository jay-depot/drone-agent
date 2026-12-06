/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultAgentConfig, toToolResultContent } from 'drone-core';

import { createTestEngine, silentLogger } from './helpers.js';
import { bootstrapPlugin } from '../src/plugins/bootstrap/index.js';
import { loadBootstrapContent } from '../src/plugins/bootstrap/loader.js';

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
  it('lists all 17 content items', async () => {
    const engine = makeEngine();
    await engine.initialize();
    const raw = await engine.executeTool('bootstrap__list', {});
    const parsed = JSON.parse(toToolResultContent(raw));
    expect(parsed.count).toBe(17);
    expect(parsed.items).toHaveLength(17);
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
});

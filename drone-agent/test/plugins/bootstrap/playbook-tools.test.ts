/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDefaultAgentConfig } from 'drone-core';

import { createTestEngine, silentLogger } from '../../helpers.js';
import { bootstrapPlugin } from '../../../src/plugins/bootstrap/index.js';
import { filePlugin } from '../../../src/plugins/file.js';
import { execPlugin } from '../../../src/plugins/exec.js';
import { cronPlugin } from '../../../src/plugins/cron/index.js';
import { configPlugin } from '../../../src/plugins/config/index.js';

const CONTENT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../src/plugins/bootstrap/content'
);

const TOOL_TOKEN = /\b[a-z][a-z0-9-]*__[a-z][a-z0-9_]*\b/g;

type ManifestItem = { id: string; kind: string; file: string };

async function playbookBodies(): Promise<Array<{ id: string; body: string }>> {
  const raw = await readFile(path.join(CONTENT_DIR, 'manifest.json'), 'utf-8');
  const parsed = JSON.parse(raw) as { items: ManifestItem[] };
  const playbooks = parsed.items.filter(item => item.kind === 'playbook');
  return Promise.all(
    playbooks.map(async item => ({
      id: item.id,
      body: await readFile(path.join(CONTENT_DIR, item.file), 'utf-8'),
    }))
  );
}

describe('playbook tool references', () => {
  it('names only tools the engine knows', async () => {
    const config = createDefaultAgentConfig();
    config.enabledPlugins = {
      bootstrap: true,
      file: true,
      exec: true,
      cron: true,
      config: true,
    };
    const engine = createTestEngine({
      plugins: [
        bootstrapPlugin,
        filePlugin,
        execPlugin,
        cronPlugin,
        configPlugin,
      ],
      config,
      logger: silentLogger(),
    });
    await engine.initialize();

    const playbooks = await playbookBodies();
    expect(playbooks.length).toBe(7);

    const missing: string[] = [];
    for (const playbook of playbooks) {
      for (const token of playbook.body.match(TOOL_TOKEN) ?? []) {
        if (!engine.getTool(token)) {
          missing.push(`${playbook.id}: ${token}`);
        }
      }
    }
    expect(missing).toEqual([]);
  });
});

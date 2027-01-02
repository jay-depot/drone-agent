/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { createDefaultAgentConfig } from 'drone-core';

import { createTestEngine, silentLogger } from '../../helpers.js';
import { bootstrapPlugin } from '../../../src/plugins/bootstrap/index.js';
import { filePlugin } from '../../../src/plugins/file.js';
import { execPlugin } from '../../../src/plugins/exec.js';
import { cronPlugin } from '../../../src/plugins/cron/index.js';
import { createConfigPlugin } from '../../../src/plugins/config/index.js';
import {
  isAlwaysAvailable,
  itemsByKind,
  namedPlugins,
  TOOL_TOKEN,
} from './helpers.js';

describe('playbook tool availability', () => {
  it('names every opt-in plugin that owns a tool the playbook uses', async () => {
    const playbooks = await itemsByKind('playbook');
    expect(playbooks.length).toBe(7);

    const unavailable: string[] = [];
    for (const playbook of playbooks) {
      const named = namedPlugins(playbook.body);
      for (const match of playbook.body.matchAll(TOOL_TOKEN)) {
        const pluginId = match[1];
        if (isAlwaysAvailable(pluginId)) continue;
        if (named.has(pluginId)) continue;
        unavailable.push(
          `${playbook.id}: ${match[0]} needs --plugin ${pluginId}`
        );
      }
    }
    expect(unavailable).toEqual([]);
  });

  it('keeps every tool token resolvable after its plugin is enabled', async () => {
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
        createConfigPlugin(),
      ],
      config,
      logger: silentLogger(),
    });
    await engine.initialize();

    const playbooks = await itemsByKind('playbook');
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

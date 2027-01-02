/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createDefaultAgentConfig, toToolResultContent } from 'drone-core';

import { createTestEngine, silentLogger } from '../../helpers.js';
import { createConfigPlugin } from '../../../src/plugins/config/index.js';

function makeEngine() {
  const config = createDefaultAgentConfig();
  config.enabledPlugins = { config: true };
  return createTestEngine({
    plugins: [createConfigPlugin()],
    config,
    logger: silentLogger(),
  });
}

describe('config.merge', () => {
  it('creates a new file from the patch', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'config-merge-'));
    const target = path.join(dir, 'config.json');
    try {
      const engine = makeEngine();
      await engine.initialize();

      const raw = await engine.executeTool('config__merge', {
        path: target,
        patch: { port: 3456 },
      });
      const parsed = JSON.parse(toToolResultContent(raw));
      expect(parsed.ok).toBe(true);
      expect(parsed.merged).toEqual({ port: 3456 });
      expect(JSON.parse(await readFile(target, 'utf-8'))).toEqual({
        port: 3456,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('merges over an existing file without dropping other keys', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'config-merge-'));
    const target = path.join(dir, 'config.json');
    try {
      await writeFile(
        target,
        JSON.stringify({ port: 3456, host: '0.0.0.0' }),
        'utf-8'
      );

      const engine = makeEngine();
      await engine.initialize();

      await engine.executeTool('config__merge', {
        path: target,
        patch: { webPort: 8080 },
      });

      expect(JSON.parse(await readFile(target, 'utf-8'))).toEqual({
        port: 3456,
        host: '0.0.0.0',
        webPort: 8080,
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('refuses a server-config validation failure and names the error', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'config-merge-'));
    const target = path.join(dir, 'config.json');
    try {
      const engine = makeEngine();
      await engine.initialize();

      await expect(
        engine.executeTool('config__merge', {
          path: target,
          patch: { notARealKey: true },
          validate: 'server-config',
        })
      ).rejects.toThrow(/refused the write.*notARealKey/);

      await expect(readFile(target, 'utf-8')).rejects.toThrow();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('expands a leading "~" to the home directory', async () => {
    const home = await mkdtemp(path.join(os.tmpdir(), 'config-merge-home-'));
    const previousHome = process.env['HOME'];
    process.env['HOME'] = home;
    try {
      const engine = makeEngine();
      await engine.initialize();

      const raw = await engine.executeTool('config__merge', {
        path: '~/.drone-coordinator/config.json',
        patch: { port: 3456 },
      });
      const parsed = JSON.parse(toToolResultContent(raw));
      expect(parsed.path).toBe(
        path.join(home, '.drone-coordinator', 'config.json')
      );
      expect(
        JSON.parse(
          await readFile(
            path.join(home, '.drone-coordinator', 'config.json'),
            'utf-8'
          )
        )
      ).toEqual({ port: 3456 });
    } finally {
      if (previousHome === undefined) {
        delete process.env['HOME'];
      } else {
        process.env['HOME'] = previousHome;
      }
      await rm(home, { recursive: true, force: true });
    }
  });
});

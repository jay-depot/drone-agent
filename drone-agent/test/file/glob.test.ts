import { describe, expect, it, afterEach } from 'vitest';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDefaultAgentConfig } from 'drone-core';
import { captureRegistration } from './setup.js';
import { filePlugin } from '../../src/plugins/file.js';

const dirs: string[] = [];

async function makeTree(): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'drone-glob-'));
  dirs.push(root);
  await mkdir(path.join(root, 'src'), { recursive: true });
  await mkdir(path.join(root, 'node_modules', 'dep'), { recursive: true });
  await mkdir(path.join(root, 'dist'), { recursive: true });
  await writeFile(path.join(root, 'src', 'a.ts'), 'a');
  await writeFile(path.join(root, 'src', 'b.ts'), 'b');
  await writeFile(path.join(root, 'node_modules', 'dep', 'index.ts'), 'dep');
  await writeFile(path.join(root, 'dist', 'a.js'), 'built');
  await writeFile(path.join(root, 'package-lock.json'), '{}');
  return root;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))
  );
});

describe('file__glob', () => {
  it('excludes node_modules, dist, and lockfiles by default', async () => {
    const root = await makeTree();
    const { registration, tools } = captureRegistration();
    await filePlugin.register(registration);
    const glob = tools.get('glob')!;

    const result = JSON.parse(await glob({ pattern: '**/*', cwd: root })) as {
      matches: string[];
    };
    expect(result.matches.some(m => m.includes('node_modules'))).toBe(false);
    expect(result.matches.some(m => m.includes('dist'))).toBe(false);
    expect(result.matches.some(m => m.includes('package-lock.json'))).toBe(
      false
    );
    expect(result.matches.some(m => m.includes('src/a.ts'))).toBe(true);
  });

  it('returns relative paths, not absolute', async () => {
    const root = await makeTree();
    const { registration, tools } = captureRegistration();
    await filePlugin.register(registration);
    const glob = tools.get('glob')!;

    const result = JSON.parse(
      await glob({ pattern: '**/*.ts', cwd: root })
    ) as { matches: string[] };
    expect(result.matches).toContain('src/a.ts');
    for (const m of result.matches) {
      expect(path.isAbsolute(m)).toBe(false);
    }
  });

  it('honours extra ignore patterns', async () => {
    const root = await makeTree();
    const { registration, tools } = captureRegistration();
    await filePlugin.register(registration);
    const glob = tools.get('glob')!;

    const result = JSON.parse(
      await glob({ pattern: '**/*.ts', cwd: root, ignore: ['**/b.ts'] })
    ) as { matches: string[] };
    expect(result.matches).toContain('src/a.ts');
    expect(result.matches).not.toContain('src/b.ts');
  });

  it('caps matches and reports totalMatches and truncated', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drone-glob-cap-'));
    dirs.push(root);
    for (let i = 0; i < 30; i++) {
      await writeFile(path.join(root, `f${i}.txt`), 'x');
    }
    const config = createDefaultAgentConfig();
    config.file.globMaxResults = 5;
    const { registration, tools } = captureRegistration({ config });
    await filePlugin.register(registration);
    const glob = tools.get('glob')!;

    const result = JSON.parse(await glob({ pattern: '*.txt', cwd: root })) as {
      matches: string[];
      totalMatches: number;
      truncated: boolean;
    };
    expect(result.matches).toHaveLength(5);
    expect(result.totalMatches).toBe(30);
    expect(result.truncated).toBe(true);
  });

  it('the maxResults argument lowers the cap but cannot exceed the configured limit', async () => {
    const root = await mkdtemp(path.join(tmpdir(), 'drone-glob-arg-'));
    dirs.push(root);
    for (let i = 0; i < 30; i++) {
      await writeFile(path.join(root, `f${i}.txt`), 'x');
    }
    const config = createDefaultAgentConfig();
    config.file.globMaxResults = 5;
    const { registration, tools } = captureRegistration({ config });
    await filePlugin.register(registration);
    const glob = tools.get('glob')!;

    const lowered = JSON.parse(
      await glob({ pattern: '*.txt', cwd: root, maxResults: 2 })
    ) as { matches: string[] };
    expect(lowered.matches).toHaveLength(2);

    const raised = JSON.parse(
      await glob({ pattern: '*.txt', cwd: root, maxResults: 1000 })
    ) as { matches: string[] };
    expect(raised.matches).toHaveLength(5);
  });
});

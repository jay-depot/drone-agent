import { describe, expect, it, afterEach } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createDefaultAgentConfig } from 'drone-core';
import { captureRegistration } from './setup.js';
import { filePlugin } from '../../src/plugins/file.js';

const dirs: string[] = [];

async function makeDirWith(files: number): Promise<string> {
  const root = await mkdtemp(path.join(tmpdir(), 'drone-list-'));
  dirs.push(root);
  for (let i = 0; i < files; i++) {
    await writeFile(path.join(root, `f${i}.txt`), 'x');
  }
  return root;
}

afterEach(async () => {
  await Promise.all(
    dirs.splice(0).map(d => rm(d, { recursive: true, force: true }))
  );
});

describe('file__list', () => {
  it('caps entries and reports totalItems and truncated', async () => {
    const root = await makeDirWith(30);
    const config = createDefaultAgentConfig();
    config.file.listMaxResults = 4;
    const { registration, tools } = captureRegistration({ config });
    await filePlugin.register(registration);
    const list = tools.get('list')!;

    const result = JSON.parse(await list({ path: root })) as {
      items: unknown[];
      totalItems: number;
      truncated: boolean;
    };
    expect(result.items).toHaveLength(4);
    expect(result.totalItems).toBe(30);
    expect(result.truncated).toBe(true);
  });

  it('reports truncated=false when everything fits', async () => {
    const root = await makeDirWith(3);
    const { registration, tools } = captureRegistration();
    await filePlugin.register(registration);
    const list = tools.get('list')!;

    const result = JSON.parse(await list({ path: root })) as {
      items: unknown[];
      totalItems: number;
      truncated: boolean;
    };
    expect(result.items).toHaveLength(3);
    expect(result.totalItems).toBe(3);
    expect(result.truncated).toBe(false);
  });

  it('the maxResults argument cannot exceed the configured limit', async () => {
    const root = await makeDirWith(30);
    const config = createDefaultAgentConfig();
    config.file.listMaxResults = 4;
    const { registration, tools } = captureRegistration({ config });
    await filePlugin.register(registration);
    const list = tools.get('list')!;

    const raised = JSON.parse(await list({ path: root, maxResults: 1000 })) as {
      items: unknown[];
    };
    expect(raised.items).toHaveLength(4);
  });
});

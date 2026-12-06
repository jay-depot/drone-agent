/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../scripts/copy-content.mjs'
);

type CopyContent = (srcDir: string, destDir: string) => Promise<number>;

async function loadCopyContent(): Promise<CopyContent> {
  const mod = (await import(pathToFileURL(SCRIPT_PATH).href)) as {
    copyContent: CopyContent;
  };
  return mod.copyContent;
}

async function writeSourceTree(root: string): Promise<void> {
  await mkdir(path.join(root, 'knowledge'), { recursive: true });
  await writeFile(path.join(root, 'knowledge', 'overview.md'), 'hi\n', 'utf-8');
  await writeFile(
    path.join(root, 'manifest.json'),
    JSON.stringify({
      items: [
        {
          id: 'overview',
          kind: 'reference',
          title: 'Overview',
          description: 'An item.',
          file: 'knowledge/overview.md',
        },
      ],
    }),
    'utf-8'
  );
}

describe('copyContent', () => {
  it('copies the manifest and every referenced file into the destination', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'copy-content-'));
    const src = path.join(base, 'src');
    const dest = path.join(base, 'dist');
    try {
      await mkdir(src, { recursive: true });
      await writeSourceTree(src);

      const count = await (await loadCopyContent())(src, dest);
      expect(count).toBe(1);

      await expect(
        access(path.join(dest, 'manifest.json'))
      ).resolves.toBeUndefined();
      await expect(
        access(path.join(dest, 'knowledge', 'overview.md'))
      ).resolves.toBeUndefined();
      expect(
        await readFile(path.join(dest, 'knowledge', 'overview.md'), 'utf-8')
      ).toBe('hi\n');
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it('rejects when a referenced file is missing', async () => {
    const base = await mkdtemp(path.join(os.tmpdir(), 'copy-content-'));
    const src = path.join(base, 'src');
    const dest = path.join(base, 'dist');
    try {
      await mkdir(src, { recursive: true });
      await writeSourceTree(src);
      await rm(path.join(src, 'knowledge', 'overview.md'));

      await expect(
        (await loadCopyContent())(src, dest)
      ).rejects.toThrow();
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });
});

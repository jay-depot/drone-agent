import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { writeFileAtomic } from '../src/shared/atomic-write.js';

describe('writeFileAtomic', () => {
  const tempDirs: string[] = [];

  async function makeTempDir(): Promise<string> {
    const dir = await mkdtemp(path.join(tmpdir(), 'drone-atomic-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(async () => {
    await Promise.all(
      tempDirs.map(dir => rm(dir, { recursive: true, force: true }))
    );
    tempDirs.length = 0;
  });

  it('writes the file contents', async () => {
    const dir = await makeTempDir();
    const target = path.join(dir, 'out.txt');

    await writeFileAtomic(target, 'hello\n');

    expect(await readFile(target, 'utf8')).toBe('hello\n');
  });

  it('creates missing parent directories', async () => {
    const dir = await makeTempDir();
    const target = path.join(dir, 'nested', 'deeper', 'out.txt');

    await writeFileAtomic(target, 'hi\n');

    expect(await readFile(target, 'utf8')).toBe('hi\n');
  });

  it('applies the requested mode', async () => {
    const dir = await makeTempDir();
    const target = path.join(dir, 'secret.env');

    await writeFileAtomic(target, 'KEY=value\n', { mode: 0o600 });

    const stats = await stat(target);
    expect(stats.mode & 0o777).toBe(0o600);
  });

  it('overwrites an existing file', async () => {
    const dir = await makeTempDir();
    const target = path.join(dir, 'out.txt');
    await writeFileAtomic(target, 'old\n');

    await writeFileAtomic(target, 'new\n');

    expect(await readFile(target, 'utf8')).toBe('new\n');
  });
});

/**
 * @vitest-environment node
 */

import { describe, expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import {
  MARKER_PREFIX,
  createCrontabManager,
  type CrontabRunner,
} from '../src/plugins/cron/crontab.js';

type FakeCrontab = {
  runner: CrontabRunner;
  content: () => string;
};

function fakeCrontab(initial: string[]): FakeCrontab {
  let stored: string[] | null = initial.length > 0 ? [...initial] : null;
  const runner: CrontabRunner = async (file, args) => {
    if (args[0] === '-l') {
      if (stored === null) {
        const err = new Error('no crontab for user') as Error & {
          code?: number;
        };
        err.code = 1;
        throw err;
      }
      return { stdout: stored.join('\n') + '\n', stderr: '' };
    }
    void file;
    const raw = await readFile(args[0], 'utf-8');
    stored = raw.split('\n');
    if (stored.length > 0 && stored[stored.length - 1] === '') {
      stored.pop();
    }
    return { stdout: '', stderr: '' };
  };
  return { runner, content: () => (stored ?? []).join('\n') };
}

describe('cron crontab manager', () => {
  it('adds a marker entry with ensureEntry', async () => {
    const fake = fakeCrontab([]);
    const cron = createCrontabManager({ run: fake.runner });

    await cron.ensureEntry({
      marker: 'memory-ingest',
      line: '0 * * * * echo hi',
    });

    expect(fake.content()).toBe(
      `${MARKER_PREFIX}memory-ingest\n0 * * * * echo hi`
    );
    expect(await cron.hasEntry('memory-ingest')).toBe(true);
  });

  it('replaces the entry instead of appending a duplicate on a second call', async () => {
    const fake = fakeCrontab([]);
    const cron = createCrontabManager({ run: fake.runner });

    await cron.ensureEntry({
      marker: 'memory-ingest',
      line: '0 * * * * echo old',
    });
    await cron.ensureEntry({
      marker: 'memory-ingest',
      line: '0 * * * * echo new',
    });

    expect(fake.content()).toBe(
      `${MARKER_PREFIX}memory-ingest\n0 * * * * echo new`
    );
  });

  it('removes the marker and its entry, leaving other lines untouched', async () => {
    const fake = fakeCrontab([
      'MAILTO=root',
      `${MARKER_PREFIX}memory-ingest`,
      '0 * * * * echo hi',
      '30 4 * * * other-job',
    ]);
    const cron = createCrontabManager({ run: fake.runner });

    await cron.removeEntry('memory-ingest');

    expect(fake.content()).toBe('MAILTO=root\n30 4 * * * other-job');
    expect(await cron.hasEntry('memory-ingest')).toBe(false);
  });

  it('does not touch unmarked lines when ensuring an entry', async () => {
    const fake = fakeCrontab(['MAILTO=root', '30 4 * * * other-job']);
    const cron = createCrontabManager({ run: fake.runner });

    await cron.ensureEntry({
      marker: 'memory-ingest',
      line: '0 * * * * echo hi',
    });

    expect(fake.content()).toBe(
      `MAILTO=root\n30 4 * * * other-job\n${MARKER_PREFIX}memory-ingest\n0 * * * * echo hi`
    );
  });

  it('treats a missing crontab as empty', async () => {
    const fake = fakeCrontab([]);
    const cron = createCrontabManager({ run: fake.runner });
    expect(await cron.readCrontab()).toEqual([]);
    expect(await cron.hasEntry('memory-ingest')).toBe(false);
  });
});

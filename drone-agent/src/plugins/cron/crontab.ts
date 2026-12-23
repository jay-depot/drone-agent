import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { DroneCronCapability, DroneCronEntry } from 'drone-core';

export const MARKER_PREFIX = '# drone-agent: ';

const execFileAsync = promisify(execFile);

export type CrontabRunner = (
  file: string,
  args: readonly string[]
) => Promise<{ stdout: string; stderr: string }>;

const defaultRunner: CrontabRunner = async (file, args) => {
  const { stdout, stderr } = await execFileAsync(file, [...args]);
  return { stdout: String(stdout), stderr: String(stderr) };
};

export type CrontabManagerOptions = { run?: CrontabRunner };

function markerLine(marker: string): string {
  return `${MARKER_PREFIX}${marker}`;
}

export function createCrontabManager(
  options: CrontabManagerOptions = {}
): DroneCronCapability {
  const run = options.run ?? defaultRunner;

  async function readCrontab(): Promise<string[]> {
    try {
      const { stdout } = await run('crontab', ['-l']);
      const lines = stdout.split('\n');
      if (lines.length > 0 && lines[lines.length - 1] === '') {
        lines.pop();
      }
      return lines;
    } catch {
      return [];
    }
  }

  async function writeCrontab(lines: string[]): Promise<void> {
    const dir = await mkdtemp(path.join(tmpdir(), 'drone-cron-'));
    const file = path.join(dir, 'crontab');
    try {
      await writeFile(
        file,
        lines.length > 0 ? lines.join('\n') + '\n' : '',
        'utf-8'
      );
      await run('crontab', [file]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }

  async function hasEntry(marker: string): Promise<boolean> {
    const lines = await readCrontab();
    return lines.includes(markerLine(marker));
  }

  async function ensureEntry(entry: DroneCronEntry): Promise<void> {
    const lines = await readCrontab();
    const at = lines.indexOf(markerLine(entry.marker));
    if (at === -1) {
      lines.push(markerLine(entry.marker), entry.line);
    } else {
      lines[at + 1] = entry.line;
    }
    await writeCrontab(lines);
  }

  async function removeEntry(marker: string): Promise<void> {
    const lines = await readCrontab();
    const at = lines.indexOf(markerLine(marker));
    if (at === -1) return;
    lines.splice(at, 2);
    await writeCrontab(lines);
  }

  return { readCrontab, hasEntry, ensureEntry, removeEntry };
}

import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_IMG, BASE_META, vmPath } from '../config.mjs';
import { sshOptions, sshTarget } from '../remote.mjs';

const execFileAsync = promisify(execFile);
const repoRoot = process.cwd();
const vmEntry = path.join(repoRoot, 'scripts/vm/vm.mjs');

const USER_SYSTEMCTL =
  'XDG_RUNTIME_DIR=/run/user/$(id -u) systemctl --user list-units --type=service --no-legend';

const HOOK_TIMEOUT = 1800000;
const TEST_TIMEOUT = 60000;

async function exists(file: string) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function runVm(command: string) {
  return execFileAsync('node', [vmEntry, command], {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
  });
}

async function ssh(user: string, remoteCommand: string) {
  const { stdout } = await execFileAsync('ssh', [
    ...sshOptions(user, { batch: true }),
    sshTarget(user),
    remoteCommand,
  ]);
  return stdout.trim();
}

describe('scripts/vm runner (live VM)', () => {
  beforeAll(async () => {
    if (
      !(await exists(vmPath(BASE_IMG))) ||
      !(await exists(vmPath(BASE_META)))
    ) {
      await runVm('bake');
    }
    await runVm('reset');
  }, HOOK_TIMEOUT);

  afterAll(async () => {
    await runVm('down').catch(() => {});
  }, HOOK_TIMEOUT);

  it(
    'installs a compatible Node 22 for bare',
    async () => {
      expect(await ssh('bare', 'node -v')).toMatch(/^v22\./);
    },
    TEST_TIMEOUT
  );

  it(
    'installs a compatible Node 22 for source',
    async () => {
      expect(await ssh('source', 'node -v')).toMatch(/^v22\./);
    },
    TEST_TIMEOUT
  );

  it(
    'has no systemd user service units for bare',
    async () => {
      expect(await ssh('bare', USER_SYSTEMCTL)).toBe('');
    },
    TEST_TIMEOUT
  );

  it(
    'has no systemd user service units for source',
    async () => {
      expect(await ssh('source', USER_SYSTEMCTL)).toBe('');
    },
    TEST_TIMEOUT
  );

  it(
    'does not let bare read the source (D6 discriminator)',
    async () => {
      let failed = false;
      try {
        await ssh('bare', 'cat /home/source/drone-agent/package.json');
      } catch {
        failed = true;
      }
      expect(failed).toBe(true);
    },
    TEST_TIMEOUT
  );

  it(
    'lets source read the synced source tree',
    async () => {
      expect(
        await ssh('source', 'ls /home/source/drone-agent/package.json')
      ).toContain('package.json');
    },
    TEST_TIMEOUT
  );

  it(
    'configures npm global installs at user scope for bare',
    async () => {
      expect(await ssh('bare', 'npm config get prefix')).toBe(
        '/home/bare/.local'
      );
    },
    TEST_TIMEOUT
  );
});

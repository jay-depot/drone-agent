import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { BASE_IMG, BASE_META, vmPath } from '../config.mjs';
import { sshOptions, sshTarget } from '../remote.mjs';
import { pidAlive, readPid } from '../state.mjs';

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

async function runVm(command: string, env?: NodeJS.ProcessEnv) {
  return execFileAsync('node', [vmEntry, command], {
    cwd: repoRoot,
    maxBuffer: 64 * 1024 * 1024,
    ...(env ? { env: { ...process.env, ...env } } : {}),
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

  it(
    'puts ~/.local/bin on the login PATH for bare',
    async () => {
      const path = await ssh(
        'bare',
        "sudo -u bare -H bash -lc 'printenv PATH'"
      );
      expect(path.split(':')).toContain('/home/bare/.local/bin');
    },
    TEST_TIMEOUT
  );

  it(
    'puts ~/.local/bin on the login PATH for source',
    async () => {
      const path = await ssh(
        'source',
        "sudo -u source -H bash -lc 'printenv PATH'"
      );
      expect(path.split(':')).toContain('/home/source/.local/bin');
    },
    TEST_TIMEOUT
  );

  it(
    'is idempotent when the VM is already up',
    async () => {
      // The beforeAll reset leaves the VM up; a second up must succeed.
      const { stdout } = await runVm('up');
      expect(stdout).toContain('already up');
    },
    TEST_TIMEOUT
  );

  it(
    'refuses to bake while the VM is running',
    async () => {
      await expect(runVm('bake')).rejects.toThrow(/pnpm vm:down/);
    },
    TEST_TIMEOUT
  );

  it('reports diagnostics and leaves the VM running when the SSH wait times out', async () => {
    await runVm('down');
    await expect(runVm('up', { VM_SSH_TIMEOUT_MS: '1' })).rejects.toThrow(
      /vm-console\.log/
    );
    // The failed up leaves the guest running so it can be inspected.
    const pid = await readPid();
    expect(pid).toBeTruthy();
    expect(pidAlive(pid as number)).toBe(true);
    await runVm('down');
  }, 120000);
});

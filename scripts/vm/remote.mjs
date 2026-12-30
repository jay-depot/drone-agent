import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { keyPathFor } from './keys.mjs';
import { SSH_HOST_PORT } from './config.mjs';

const execFileAsync = promisify(execFile);

const HOST = '127.0.0.1';
export const BAKED_SENTINEL = '/var/lib/drone-vm-baked';

// Kill any process holding the SSH host-forward port. A stale VM from an
// earlier run holds the port, and a new QEMU then fails to bind the forward.
export async function freeSshHostPort(port = SSH_HOST_PORT) {
  try {
    await execFileAsync('fuser', ['-k', `${port}/tcp`]);
  } catch {
    // No process holds the port.
  }
}

export function sshOptions(user, { batch = false } = {}) {
  const options = [
    '-p',
    String(SSH_HOST_PORT),
    '-i',
    keyPathFor(user),
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'UserKnownHostsFile=/dev/null',
    '-o',
    'LogLevel=ERROR',
    '-o',
    'ConnectTimeout=5',
  ];
  if (batch) options.push('-o', 'BatchMode=yes');
  return options;
}

export function sshTarget(user) {
  return `${user}@${HOST}`;
}

export function sshCommand(user, remoteCommand, options) {
  return ['ssh', ...sshOptions(user, options), sshTarget(user), remoteCommand];
}

export async function runSsh(user, remoteCommand, options) {
  const { stdout } = await execFileAsync('ssh', [
    ...sshOptions(user, options),
    sshTarget(user),
    remoteCommand,
  ]);
  return stdout;
}

export async function waitForSsh(timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await execFileAsync('ssh', [
        ...sshOptions('source', { batch: true }),
        sshTarget('source'),
        'true',
      ]);
      return;
    } catch {
      if (Date.now() > deadline) {
        throw new Error('The VM did not accept SSH within the timeout.');
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}

export async function isBakeComplete() {
  try {
    const out = await runSsh(
      'source',
      `test -f ${BAKED_SENTINEL} && echo READY`,
      { batch: true }
    );
    return out.includes('READY');
  } catch {
    return false;
  }
}

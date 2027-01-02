import { execFile } from 'node:child_process';
import net from 'node:net';
import { promisify } from 'node:util';
import { keyPathFor } from './keys.mjs';
import { SSH_HOST_PORT } from './config.mjs';

const execFileAsync = promisify(execFile);

const HOST = '127.0.0.1';

// Kill any process holding the SSH host-forward port. A stale VM from an
// earlier run holds the port, and a new QEMU then fails to bind the forward.
export async function freeSshHostPort(port = SSH_HOST_PORT) {
  try {
    await execFileAsync('fuser', ['-k', `${port}/tcp`]);
  } catch {
    // No process holds the port.
  }
}

// Ask the host TCP stack what answers on a port. The states mean different
// things for a QEMU slirp forward: 'listening' = bound and answering (the
// guest may still be booting, so sshd can reset the connection);
// 'refused' = nothing is bound (a failed or missing forward); 'timeout' =
// something holds the port but does not answer.
export function probeForwardPort(port, timeoutMs = 2000) {
  return new Promise(resolve => {
    const socket = new net.Socket();
    let settled = false;
    const settle = value => {
      if (settled) return;
      settled = true;
      socket.destroy();
      resolve(value);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => settle('listening'));
    socket.once('timeout', () => settle('timeout'));
    socket.once('error', err =>
      settle(err.code === 'ECONNREFUSED' ? 'refused' : 'error')
    );
    socket.connect(port, '127.0.0.1');
  });
}

// Wait until nothing is bound on the port. fuser -k returns before the kernel
// releases the socket, so a QEMU spawned immediately after can fail to bind
// its forward and boot with no SSH route at all.
export async function waitPortFree(port, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const state = await probeForwardPort(port, 500);
    if (state === 'refused') return true;
    if (Date.now() > deadline) return false;
    await new Promise(resolve => setTimeout(resolve, 250));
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

export async function runSsh(user, remoteCommand, options) {
  const { stdout } = await execFileAsync('ssh', [
    ...sshOptions(user, options),
    sshTarget(user),
    remoteCommand,
  ]);
  return stdout;
}

export async function waitForSsh(timeoutMs = 60000) {
  const start = Date.now();
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await execFileAsync('ssh', [
        ...sshOptions('source', { batch: true }),
        sshTarget('source'),
        'true',
      ]);
      return;
    } catch (err) {
      if (Date.now() > deadline) {
        const error = new Error(
          'The VM did not accept SSH within the timeout.'
        );
        error.elapsedMs = Date.now() - start;
        error.lastError = err;
        throw error;
      }
      await new Promise(resolve => setTimeout(resolve, 1000));
    }
  }
}

// One cheap SSH probe. Used to tell "already up" from "running but still
// booting" without waiting out a full timeout.
export async function sshReady() {
  try {
    await execFileAsync('ssh', [
      ...sshOptions('source', { batch: true }),
      sshTarget('source'),
      'true',
    ]);
    return true;
  } catch {
    return false;
  }
}

// Wait until a file exists in the guest. cloud-init writes its completion
// record only after every final-stage module (runcmd included) has finished,
// so this is the "the guest has finished provisioning" signal.
export async function waitGuestFile(
  path,
  timeoutMs = 60000,
  intervalMs = 2000
) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    try {
      await runSsh('source', `sudo test -f ${path}`, { batch: true });
      return;
    } catch {
      if (Date.now() > deadline) {
        throw new Error(`The guest did not create ${path} within the timeout.`);
      }
      await new Promise(resolve => setTimeout(resolve, intervalMs));
    }
  }
}

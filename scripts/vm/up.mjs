import { spawn } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import path from 'node:path';
import {
  BASE_IMG,
  CPUS,
  MEMORY_MB,
  OVERLAY_IMG,
  RUN_PID,
  RUN_SOCK,
  SSH_GUEST_PORT,
  SSH_HOST_PORT,
  VM_DIR,
  sshArgs,
  vmPath,
} from './config.mjs';
import { resolveQemuBinary } from './path.mjs';
import { pidAlive, readPid } from './state.mjs';
import { freeSshHostPort, waitForSsh } from './remote.mjs';

const execFileAsync = promisify(execFile);

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export async function up() {
  const qemuSystem = resolveQemuBinary('qemu-system-x86_64');
  const qemuImg = resolveQemuBinary('qemu-img');

  if (!(await exists(vmPath(BASE_IMG)))) {
    throw new Error('No base image. Run `pnpm vm:bake` first.');
  }

  const pid = await readPid();
  if (pid && pidAlive(pid)) {
    throw new Error('The VM is already running. Run `pnpm vm:down` first.');
  }

  await mkdir(path.resolve(process.cwd(), VM_DIR), { recursive: true });

  if (!(await exists(vmPath(OVERLAY_IMG)))) {
    await execFileAsync(qemuImg, [
      'create',
      '-f',
      'qcow2',
      '-F',
      'qcow2',
      '-b',
      vmPath(BASE_IMG),
      vmPath(OVERLAY_IMG),
    ]);
  }

  // A stale process can hold the SSH host-forward port, which makes the new
  // QEMU fail to bind the forward. Clear it first.
  await freeSshHostPort();

  const qemu = spawn(
    qemuSystem,
    sshArgs(qemuSystem, qemuImg, {
      sock: vmPath(RUN_SOCK),
      disk: vmPath(OVERLAY_IMG),
      pidfile: vmPath(RUN_PID),
      cpus: CPUS,
      memoryMb: MEMORY_MB,
      hostPort: SSH_HOST_PORT,
      guestPort: SSH_GUEST_PORT,
      daemonize: true,
    }),
    { stdio: 'ignore' }
  );

  await new Promise((resolve, reject) => {
    qemu.on('exit', code =>
      code === 0 ? resolve() : reject(new Error(`QEMU exited ${code}`))
    );
    qemu.on('error', reject);
  });

  await waitForSsh(60000);

  console.log('The VM is up.');
  console.log(`  bare:   ssh -p ${SSH_HOST_PORT} bare@127.0.0.1`);
  console.log(`  source: ssh -p ${SSH_HOST_PORT} source@127.0.0.1`);
}

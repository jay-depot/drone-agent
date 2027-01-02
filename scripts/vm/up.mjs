import { spawn } from 'node:child_process';
import { access, mkdir, readFile, unlink } from 'node:fs/promises';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import path from 'node:path';
import {
  BASE_IMG,
  CONSOLE_LOG,
  CPUS,
  MEMORY_MB,
  OVERLAY_IMG,
  RUN_PID,
  RUN_SOCK,
  SSH_GUEST_PORT,
  SSH_HOST_PORT,
  VM_DIR,
  sshArgs,
  sshWaitTimeoutMs,
  vmPath,
} from './config.mjs';
import { resolveQemuBinary } from './path.mjs';
import { pidAlive, readPid } from './state.mjs';
import {
  freeSshHostPort,
  probeForwardPort,
  sshReady,
  waitForSsh,
  waitPortFree,
} from './remote.mjs';
import { classifyBootStage, formatUpFailure } from './diagnose.mjs';

const execFileAsync = promisify(execFile);

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

async function readConsole() {
  return readFile(vmPath(CONSOLE_LOG), 'utf8').catch(() => '');
}

// One operator-facing report for "the guest is running but SSH is not ready".
// Both the timed-out path and the already-running path print this.
async function failureReport({ headline, timeoutMs, elapsedMs }) {
  const pid = await readPid();
  const portProbe = await probeForwardPort(SSH_HOST_PORT);
  const consoleText = await readConsole();
  const boot = classifyBootStage(consoleText);
  return formatUpFailure({
    headline,
    timeoutMs,
    elapsedMs,
    boot,
    portProbe,
    sshHostPort: SSH_HOST_PORT,
    pid: pid && pidAlive(pid) ? pid : null,
    consolePath: vmPath(CONSOLE_LOG),
    consoleText,
  });
}

function printLogins() {
  console.log(`  bare:   ssh -p ${SSH_HOST_PORT} bare@127.0.0.1`);
  console.log(`  source: ssh -p ${SSH_HOST_PORT} source@127.0.0.1`);
}

// The slirp forward binds during QEMU startup, so a single probe right after
// spawn can race the bind. Retry briefly; 'refused' only means "the forward
// did not come up" once the QEMU process is alive and the port still refuses.
async function waitForwardBound() {
  const deadline = Date.now() + 3000;
  for (;;) {
    const state = await probeForwardPort(SSH_HOST_PORT, 1000);
    if (state !== 'refused') return state;
    const pid = await readPid();
    if (!pid || !pidAlive(pid)) return 'refused';
    if (Date.now() > deadline) return 'refused';
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

export async function up() {
  const qemuSystem = resolveQemuBinary('qemu-system-x86_64');
  const qemuImg = resolveQemuBinary('qemu-img');

  if (!(await exists(vmPath(BASE_IMG)))) {
    throw new Error('No base image. Run `pnpm vm:bake` first.');
  }

  // Idempotency, checked BEFORE any port cleanup: a running VM owns this
  // forward, and freeing the port here would kill our own SSH route.
  const existingPid = await readPid();
  if (existingPid && pidAlive(existingPid)) {
    if (await sshReady()) {
      console.log('The VM is already up.');
      printLogins();
      return;
    }
    throw new Error(
      await failureReport({
        headline:
          'The VM is already running, but SSH is not accepting connections yet.',
        timeoutMs: 0,
        elapsedMs: 0,
      })
    );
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
  // QEMU fail to bind the forward. Clear it, then wait for the kernel to
  // actually release the socket before spawning.
  await freeSshHostPort();
  if (!(await waitPortFree(SSH_HOST_PORT, 10000))) {
    throw new Error(
      `Port ${SSH_HOST_PORT} is still in use after clearing it. Find the holder with: fuser -v ${SSH_HOST_PORT}/tcp`
    );
  }

  // Capture the guest serial console so a failed boot can be diagnosed.
  const consoleLog = vmPath(CONSOLE_LOG);
  await unlink(consoleLog).catch(() => {});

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
      serial: `file:${consoleLog}`,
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

  // The slirp forward binds at QEMU startup. 'refused' here means the forward
  // never came up, which has its own cause and its own fix.
  const earlyProbe = await waitForwardBound();
  if (earlyProbe === 'refused') {
    const pid = await readPid();
    if (!pid || !pidAlive(pid)) {
      throw new Error(
        `QEMU is not running after startup. Check ${vmPath('run.pid')} and the QEMU output.`
      );
    }
    throw new Error(
      `QEMU (pid ${pid}) is running but port ${SSH_HOST_PORT} refuses connections — the slirp forward did not bind. Another process may have taken the port; check with: fuser -v ${SSH_HOST_PORT}/tcp`
    );
  }

  const timeoutMs = sshWaitTimeoutMs();
  try {
    await waitForSsh(timeoutMs);
  } catch (err) {
    // The guest may simply still be booting: leave it running and report what
    // the console shows instead of a bare timeout.
    throw new Error(
      await failureReport({
        headline: 'SSH wait failed — diagnostics',
        timeoutMs,
        elapsedMs: err.elapsedMs ?? timeoutMs,
      }),
      { cause: err }
    );
  }

  console.log('The VM is up.');
  printLogins();
}

import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, rename, unlink } from 'node:fs/promises';
import { createWriteStream } from 'node:fs';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import {
  BASE_IMG,
  BASE_META,
  CPUS,
  DISK_GB,
  MEMORY_MB,
  OVERLAY_IMG,
  RUN_SOCK,
  SSH_GUEST_PORT,
  SSH_HOST_PORT,
  VM_DIR,
  seedSmbios,
  sshArgs,
  vmPath,
} from './config.mjs';
import { ensureKeys } from './keys.mjs';
import { resolveQemuBinary } from './path.mjs';
import { startSeedServer } from './seed.mjs';
import { pidAlive, readPid, writeBaseMeta } from './state.mjs';
import { qmpCommand } from './qmp.mjs';
import { freeSshHostPort } from './remote.mjs';

const execFileAsync = promisify(execFile);

const DEBIAN_IMAGE_URL =
  'https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2';

const BAKE_TIMEOUT_MS = 600000;
const CONSOLE_MARKER = 'DRONE_VM_BAKE_READY';

async function downloadImage(dest) {
  const response = await fetch(DEBIAN_IMAGE_URL);
  if (!response.ok || !response.body) {
    throw new Error(`Failed to download the image: HTTP ${response.status}`);
  }
  const hash = createHash('sha256');
  const body = Readable.fromWeb(response.body);
  body.on('data', chunk => hash.update(chunk));
  await pipeline(body, createWriteStream(dest));
  return hash.digest('hex');
}

async function readPinnedNodeVersion() {
  try {
    const response = await fetch('https://nodejs.org/dist/index.json');
    const index = await response.json();
    const candidates = index.filter(
      entry => entry.version.startsWith('v22.') && entry.lts
    );
    return candidates[0]?.version ?? 'v22.x';
  } catch {
    return 'v22.x';
  }
}

export async function bake() {
  const qemuSystem = resolveQemuBinary('qemu-system-x86_64');
  const qemuImg = resolveQemuBinary('qemu-img');

  // A bake REPLACES base.qcow2. An overlay from a previous bake has the old
  // base as its backing file; booting it over the new base corrupts the rootfs
  // by construction (the guest panics at init). Refuse under a running VM.
  const runningPid = await readPid();
  if (runningPid && pidAlive(runningPid)) {
    throw new Error(
      `The VM is running (pid ${runningPid}). Run \`pnpm vm:down\` before rebaking.`
    );
  }

  await mkdir(path.resolve(process.cwd(), VM_DIR), { recursive: true });
  const publicKeys = await ensureKeys();

  const tmpImage = vmPath('base.download');
  const sha256 = await downloadImage(tmpImage);
  await rename(tmpImage, vmPath(BASE_IMG));

  await execFileAsync(qemuImg, ['resize', vmPath(BASE_IMG), `${DISK_GB}G`]);

  const server = await startSeedServer(publicKeys);
  const nodeVersion = await readPinnedNodeVersion();

  const consoleLog = vmPath('bake-console.log');
  await unlink(consoleLog).catch(() => {});
  await freeSshHostPort();

  const qemu = spawn(
    qemuSystem,
    sshArgs(qemuSystem, qemuImg, {
      sock: vmPath(RUN_SOCK),
      disk: vmPath(BASE_IMG),
      pidfile: vmPath('bake.pid'),
      cpus: CPUS,
      memoryMb: MEMORY_MB,
      hostPort: SSH_HOST_PORT,
      guestPort: SSH_GUEST_PORT,
      serial: `file:${consoleLog}`,
      smbios: seedSmbios(server.port),
      daemonize: true,
    }),
    { stdio: 'inherit' }
  );

  await new Promise((resolve, reject) => {
    qemu.on('exit', code =>
      code === 0 ? resolve() : reject(new Error(`QEMU exited ${code}`))
    );
    qemu.on('error', reject);
  });

  try {
    const deadline = Date.now() + BAKE_TIMEOUT_MS;
    for (;;) {
      const text = await readFile(consoleLog, 'utf8').catch(() => '');
      if (text.includes(CONSOLE_MARKER)) break;
      if (Date.now() > deadline) {
        throw new Error('The bake did not finish within the timeout.');
      }
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  } finally {
    await qmpCommand(vmPath(RUN_SOCK), 'quit').catch(() => {});
    await server.close();
    await unlink(vmPath('bake.pid')).catch(() => {});
    await unlink(vmPath(RUN_SOCK)).catch(() => {});
    await access(vmPath(BASE_META)).catch(() => {});
  }

  await writeBaseMeta({
    image: DEBIAN_IMAGE_URL,
    sha256,
    node: nodeVersion,
    bakedAt: new Date().toISOString(),
  });

  // The previous bake's overlay has the OLD base as its backing file; booted
  // over the new base its rootfs is corrupt by construction (the guest panics
  // at init). Drop it so the next `up` builds a fresh copy-on-write overlay.
  await unlink(vmPath(OVERLAY_IMG)).catch(() => {});

  console.log('Base image is ready.');
  console.log(`  ${vmPath(BASE_IMG)}`);
  console.log(`  ${vmPath(BASE_META)}`);
  console.log(
    'The overlay from the previous bake was removed; the next `pnpm vm:up` creates a fresh one.'
  );
}

import { execFile } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { promisify } from 'node:util';
import { BASE_IMG, OVERLAY_IMG, vmPath } from './config.mjs';
import { resolveQemuBinary } from './path.mjs';
import { down } from './down.mjs';
import { up } from './up.mjs';
import { sync } from './sync.mjs';
import { pidAlive, readPid } from './state.mjs';

const execFileAsync = promisify(execFile);

export async function reset() {
  const qemuImg = resolveQemuBinary('qemu-img');
  const pid = await readPid();
  if (pid && pidAlive(pid)) {
    await down();
  }

  await rm(vmPath(OVERLAY_IMG), { force: true });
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

  await up();
  await sync();

  console.log('The VM is reset to the initialized state.');
}

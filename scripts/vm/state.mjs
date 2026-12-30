import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { BASE_META, RUN_PID, RUN_SOCK, VM_DIR, vmPath } from './config.mjs';

export async function readBaseMeta() {
  try {
    const raw = await readFile(vmPath(BASE_META), 'utf8');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export async function writeBaseMeta(meta) {
  await mkdir(path.resolve(process.cwd(), VM_DIR), { recursive: true });
  await writeFile(
    vmPath(BASE_META),
    `${JSON.stringify(meta, null, 2)}\n`,
    'utf8'
  );
}

export async function readPidFile(file) {
  try {
    const raw = await readFile(file, 'utf8');
    const pid = Number(raw.trim());
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

export async function readPid() {
  return readPidFile(vmPath(RUN_PID));
}

export function pidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function clearRunFiles() {
  await rm(vmPath(RUN_PID), { force: true });
  await rm(vmPath(RUN_SOCK), { force: true });
}

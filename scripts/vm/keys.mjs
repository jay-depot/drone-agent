import { execFile } from 'node:child_process';
import { access, mkdir, readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import path from 'node:path';
import { KEYS_DIR, USERS, VM_DIR, vmPath } from './config.mjs';

const execFileAsync = promisify(execFile);

async function exists(file) {
  try {
    await access(file);
    return true;
  } catch {
    return false;
  }
}

export function keyPathFor(user) {
  return vmPath(path.join(KEYS_DIR, user));
}

export async function ensureKeys() {
  await mkdir(path.resolve(process.cwd(), VM_DIR, KEYS_DIR), {
    recursive: true,
  });
  const publicKeys = {};
  for (const user of USERS) {
    const priv = keyPathFor(user.name);
    if (!(await exists(priv))) {
      await execFileAsync('ssh-keygen', [
        '-t',
        'ed25519',
        '-f',
        priv,
        '-N',
        '',
        '-q',
        '-C',
        `drone-vm-${user.name}`,
      ]);
    }
    publicKeys[user.name] = (await readFile(`${priv}.pub`, 'utf8')).trim();
  }
  return publicKeys;
}

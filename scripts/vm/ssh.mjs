import { spawn } from 'node:child_process';
import { USERS } from './config.mjs';
import { keyPathFor } from './keys.mjs';
import { SSH_HOST_PORT } from './config.mjs';

const names = USERS.map(user => user.name);

export async function ssh() {
  const user = process.argv[3];
  if (!names.includes(user)) {
    console.error(`Usage: pnpm vm:ssh <${names.join('|')}>`);
    process.exit(2);
  }

  const child = spawn(
    'ssh',
    [
      '-p',
      String(SSH_HOST_PORT),
      '-i',
      keyPathFor(user),
      '-o',
      'StrictHostKeyChecking=no',
      '-o',
      'UserKnownHostsFile=/dev/null',
      `${user}@127.0.0.1`,
    ],
    { stdio: 'inherit' }
  );
  child.on('exit', code => process.exit(code ?? 0));
}

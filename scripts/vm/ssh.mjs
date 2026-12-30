import { spawn } from 'node:child_process';
import { USERS, CONSOLE_LOG, vmPath } from './config.mjs';
import { keyPathFor } from './keys.mjs';
import { SSH_HOST_PORT } from './config.mjs';
import { pidAlive, readPid } from './state.mjs';

const names = USERS.map(user => user.name);

export async function ssh() {
  const user = process.argv[3];
  if (!names.includes(user)) {
    console.error(`Usage: pnpm vm:ssh <${names.join('|')}>`);
    process.exit(2);
  }

  // Distinguish "the VM is not running" from "the guest is still booting".
  // Both surface as a failed ssh, but their fixes differ.
  const pid = await readPid();
  if (!pid || !pidAlive(pid)) {
    console.error('The VM is not running. Start it with `pnpm vm:up` first.');
    process.exit(1);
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

  child.on('exit', (code, signal) => {
    if (code === 255) {
      // ssh's own "connection failed" code. The common causes here are a
      // forward that exists but a guest sshd that is not accepting yet
      // (Connection reset), or no forward at all (Connection refused).
      console.error(
        [
          `ssh could not connect (exit 255). The VM process ${pid} is running.`,
          `  "Connection reset" means the guest is still booting (wait ~30s and retry) or it died — check the console log for a kernel panic.`,
          `  If it was "Connection refused", the slirp forward is gone; run \`pnpm vm:down\` then \`pnpm vm:up\`.`,
          `  The guest serial console is at ${vmPath(CONSOLE_LOG)}.`,
        ].join('\n')
      );
    }
    process.exit(code ?? (signal ? 1 : 0));
  });
}

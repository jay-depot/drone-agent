import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { keyPathFor } from './keys.mjs';
import { SSH_HOST_PORT } from './config.mjs';

const execFileAsync = promisify(execFile);

// `dist` and `*.tsbuildinfo` are gitignored build artifacts. They are excluded
// from the copy so the VM tree is a clean source checkout: a stale
// `*.tsbuildinfo` makes `tsc -b` skip compiling (it trusts the build-info), so
// no `dist/` is emitted. `node_modules` is excluded and kept on the VM.
const EXCLUDES = [
  '.git',
  'node_modules',
  'dist',
  '*.tsbuildinfo',
  '.drone-agent/vm',
  'test-results',
  '.pnpm-store',
];

const CLEAN_BUILD_INFO =
  'cd ~/drone-agent && find . -name "*.tsbuildinfo" -not -path "./node_modules/*" -delete';

export function sshInvocation(user, remoteCommand) {
  return [
    '-p',
    String(SSH_HOST_PORT),
    '-i',
    keyPathFor(user),
    '-o',
    'StrictHostKeyChecking=no',
    '-o',
    'UserKnownHostsFile=/dev/null',
    '-o',
    'BatchMode=yes',
    '-o',
    'LogLevel=ERROR',
    `${user}@127.0.0.1`,
    remoteCommand,
  ];
}

const sshTransport = [
  'ssh',
  '-p',
  String(SSH_HOST_PORT),
  '-i',
  keyPathFor('source'),
  '-o',
  'StrictHostKeyChecking=no',
  '-o',
  'UserKnownHostsFile=/dev/null',
  '-o',
  'LogLevel=ERROR',
].join(' ');

export async function sync() {
  const args = [
    '-az',
    '--delete',
    '-e',
    sshTransport,
    ...EXCLUDES.flatMap(entry => ['--exclude', entry]),
    `${process.cwd()}/`,
    'source@127.0.0.1:~/drone-agent/',
  ];

  await execFileAsync('rsync', args, { maxBuffer: 64 * 1024 * 1024 });

  // rsync leaves excluded files on the receiver, so a pre-existing
  // *.tsbuildinfo survives. Remove any so the next build is a real build.
  await execFileAsync('ssh', sshInvocation('source', CLEAN_BUILD_INFO));

  console.log('The source is copied into source@vm:~/drone-agent/.');
}

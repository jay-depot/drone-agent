import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { keyPathFor } from './keys.mjs';
import { SSH_HOST_PORT } from './config.mjs';
import { pidAlive, readPid } from './state.mjs';
import { runSsh } from './remote.mjs';
import {
  evaluateProvisioning,
  parseProvisioningReport,
  provisioningProbeCommand,
} from './verify.mjs';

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
  const pid = await readPid();
  if (!pid || !pidAlive(pid)) {
    throw new Error('The VM is not running. Run `pnpm vm:up` first.');
  }

  // The rsync target is ~source/drone-agent, which only exists when the guest
  // is fully provisioned. A base image sealed before cloud-init finished makes
  // rsync fail deep inside its own output; diagnose that here instead.
  const report = await runSsh('source', provisioningProbeCommand(), {
    batch: true,
  }).catch(() => null);
  if (report !== null) {
    const evaluation = evaluateProvisioning(parseProvisioningReport(report));
    if (!evaluation.ok) {
      const failed = evaluation.checks.filter(check => !check.ok);
      throw new Error(
        `The guest is not correctly provisioned, so there is nowhere to copy the source (${failed.map(check => `${check.label}: ${check.detail}`).join('; ')}). The base image was likely sealed before cloud-init finished; run \`pnpm vm:bake\` again.`
      );
    }
  }

  const args = [
    '-az',
    '--delete',
    '-e',
    sshTransport,
    ...EXCLUDES.flatMap(entry => ['--exclude', entry]),
    `${process.cwd()}/`,
    'source@127.0.0.1:~/drone-agent/',
  ];

  try {
    await execFileAsync('rsync', args, { maxBuffer: 64 * 1024 * 1024 });
  } catch (err) {
    const tail = (err.stderr ?? '')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .slice(-3)
      .join(' | ');
    throw new Error(
      `rsync failed (exit ${err.code ?? 'unknown'}): ${tail || err.message}`,
      { cause: err }
    );
  }

  // rsync leaves excluded files on the receiver, so a pre-existing
  // *.tsbuildinfo survives. Remove any so the next build is a real build.
  await execFileAsync('ssh', sshInvocation('source', CLEAN_BUILD_INFO));

  console.log('The source is copied into source@vm:~/drone-agent/.');
}

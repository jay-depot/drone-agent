import path from 'node:path';

export const VM_DIR = path.join('.drone-agent', 'vm');
export const BASE_IMG = 'base.qcow2';
export const OVERLAY_IMG = 'overlay.qcow2';
export const BASE_META = 'base.json';
export const KEYS_DIR = 'keys';
export const RUN_PID = 'run.pid';
export const RUN_SOCK = 'run.sock';
export const SEED_DIR = 'seed';

export const SSH_HOST_PORT = 2222;
export const SSH_GUEST_PORT = 22;

export const CPUS = 2;
// A from-source `pnpm install` builds native modules (node-pty) and extracts
// onnxruntime-node's CUDA libraries; 2048 MB is OOM-killed (exit 137). 4096 MB
// fits it on a host with room to spare.
export const MEMORY_MB = 4096;
export const DISK_GB = 20;

// The cloud-init NoCloud network seed address. 10.0.2.2 is the host address on
// the QEMU slirp network, so the guest reaches the seed HTTP server through it.
export const SLIRP_HOST_ADDR = '10.0.2.2';

// Change this list to rebuild the VM with different users. Each entry is a
// boot-level concern only (this file never applies them).
export const USERS = [
  { name: 'bare', password: 'bare', sudo: true },
  { name: 'source', password: 'source', sudo: true },
];

// `up` captures the guest's serial console here, so a failed boot can be
// diagnosed. (The bake writes its own bake-console.log.)
export const CONSOLE_LOG = 'vm-console.log';

// Guest paths the bake depends on. /var/lib/drone-vm-baked is the seed's last
// runcmd item; result.json is cloud-init's own completion record, written
// only after every final-stage module has finished.
export const BAKED_SENTINEL = '/var/lib/drone-vm-baked';
export const CLOUD_INIT_RESULT = '/var/lib/cloud/data/result.json';
export function vmPath(name) {
  return path.resolve(process.cwd(), VM_DIR, name);
}

// How long `up` waits for the guest to accept SSH. A cold first boot of a
// freshly created overlay can outwait a short timeout on a busy host; override
// with VM_SSH_TIMEOUT_MS (tests use small values).
export function sshWaitTimeoutMs() {
  const raw = Number(process.env.VM_SSH_TIMEOUT_MS ?? '');
  return Number.isFinite(raw) && raw > 0 ? raw : 120000;
}

export function seedSmbios(port) {
  return `type=1,serial=ds=nocloud-net;s=http://${SLIRP_HOST_ADDR}:${port}/`;
}

export function sshArgs(binary, qemuImg, opts) {
  const args = [
    '-enable-kvm',
    '-cpu',
    'host',
    '-m',
    String(opts.memoryMb),
    '-smp',
    String(opts.cpus),
    '-display',
    'none',
    '-qmp',
    `unix:${opts.sock},server=on,wait=off`,
    '-serial',
    opts.serial ?? 'null',
    '-nic',
    `user,model=virtio-net-pci,hostfwd=tcp:127.0.0.1:${opts.hostPort}-:${opts.guestPort}`,
    '-drive',
    `file=${opts.disk},if=virtio,format=qcow2`,
    '-pidfile',
    opts.pidfile,
  ];
  if (opts.smbios) args.push('-smbios', opts.smbios);
  if (opts.daemonize) args.push('-daemonize');
  return args;
}

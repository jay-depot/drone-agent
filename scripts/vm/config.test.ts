import { describe, expect, it } from 'vitest';
import {
  SSH_GUEST_PORT,
  SSH_HOST_PORT,
  USERS,
  sshArgs,
  vmPath,
} from './config.mjs';

describe('scripts/vm/config', () => {
  it('resolves the base image under .drone-agent/vm/', () => {
    const resolved = vmPath('base.qcow2');
    expect(resolved).toContain('.drone-agent/vm');
    expect(resolved.endsWith('base.qcow2')).toBe(true);
  });

  it('defines exactly the bare and source users', () => {
    expect(USERS.map(user => user.name)).toEqual(['bare', 'source']);
  });

  it('builds the QEMU arguments with the SSH forward, KVM, disk and pidfile', () => {
    const args = sshArgs('qemu-system-x86_64', 'qemu-img', {
      sock: '/tmp/vm.sock',
      disk: '/tmp/overlay.qcow2',
      pidfile: '/tmp/vm.pid',
      cpus: 2,
      memoryMb: 2048,
      hostPort: SSH_HOST_PORT,
      guestPort: SSH_GUEST_PORT,
    });
    const joined = args.join(' ');
    expect(joined).toContain('-enable-kvm');
    expect(joined).toContain('hostfwd=tcp:127.0.0.1:2222-:22');
    expect(joined).toContain('file=/tmp/overlay.qcow2,if=virtio,format=qcow2');
    expect(joined).toContain('-pidfile /tmp/vm.pid');
  });

  it('adds the smbios and daemonize flags only when requested', () => {
    const base = {
      sock: '/tmp/vm.sock',
      disk: '/tmp/overlay.qcow2',
      pidfile: '/tmp/vm.pid',
      cpus: 2,
      memoryMb: 2048,
      hostPort: 2222,
      guestPort: 22,
    };
    expect(sshArgs('q', 'qi', base).join(' ')).not.toContain('-smbios');
    const withSeed = sshArgs('q', 'qi', {
      ...base,
      smbios: 'type=1,serial=ds=nocloud-net',
      daemonize: true,
    }).join(' ');
    expect(withSeed).toContain('-smbios');
    expect(withSeed).toContain('-daemonize');
  });
});

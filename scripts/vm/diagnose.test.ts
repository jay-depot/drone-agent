import { describe, expect, it } from 'vitest';
import {
  classifyBootStage,
  formatDuration,
  formatUpFailure,
  lastLines,
} from './diagnose.mjs';

const KERNEL_BOOT = [
  'SeaBIOS (version 1.16.0)',
  "Booting `Debian GNU/Linux'",
  '[    0.000000] Linux version 6.12.122+deb13-cloud-amd64',
  '[    0.412000] systemd[1]: Detected virtualization kvm.',
  '[    1.204000] systemd[1]: Reached target Multi-User System.',
  '[    1.316000] systemd[1]: Started OpenBSD Secure Shell server.',
  'drone-vm login:',
].join('\n');

describe('classifyBootStage', () => {
  it('reports no-output for an empty console', () => {
    for (const text of ['', '   \n  ']) {
      const boot = classifyBootStage(text);
      expect(boot.stage).toBe('no-output');
    }
  });

  it('reports pre-kernel when only firmware output exists', () => {
    const boot = classifyBootStage(
      "SeaBIOS (version 1.16.0)\nBooting `Debian GNU/Linux'"
    );
    expect(boot.stage).toBe('pre-kernel');
  });

  it('reports kernel when the kernel started but systemd has not', () => {
    const boot = classifyBootStage(
      '[    0.000000] Linux version 6.12.122+deb13'
    );
    expect(boot.stage).toBe('kernel');
  });

  it('reports userspace when systemd is up but sshd has not started', () => {
    const text = [
      '[    0.000000] Linux version 6.12.122+deb13',
      '[    0.412000] systemd[1]: Detected virtualization kvm.',
      '[    1.204000] systemd[1]: Reached target Multi-User System.',
    ].join('\n');
    expect(classifyBootStage(text).stage).toBe('userspace');
  });

  it('reports multi-user when sshd is up and ssh still failed', () => {
    expect(classifyBootStage(KERNEL_BOOT).stage).toBe('multi-user');
  });

  it('reports kernel-panic ahead of every other stage', () => {
    const text = `${KERNEL_BOOT}\nKernel panic - not syncing: Attempted to kill init!`;
    expect(classifyBootStage(text).stage).toBe('kernel-panic');
  });

  it('matches sshd case-insensitively via "Secure Shell"', () => {
    expect(classifyBootStage(KERNEL_BOOT).stage).toBe('multi-user');
  });
});

describe('lastLines', () => {
  it('returns the last N non-empty lines, oldest first', () => {
    const text = ['one', '', 'two', 'three', 'four'].join('\n');
    expect(lastLines(text, 2)).toEqual(['three', 'four']);
  });

  it('returns fewer lines when the text is short', () => {
    expect(lastLines('only', 5)).toEqual(['only']);
  });

  it('returns an empty array for empty text', () => {
    expect(lastLines('', 10)).toEqual([]);
  });

  it('strips carriage returns from console output', () => {
    expect(lastLines('a\r\nb\r', 2)).toEqual(['a', 'b']);
  });
});

describe('formatUpFailure', () => {
  const base = {
    timeoutMs: 120000,
    elapsedMs: 120340,
    boot: classifyBootStage(''),
    portProbe: 'listening',
    sshHostPort: 2222,
    pid: 4242,
    consolePath: '/repo/.drone-agent/vm/vm-console.log',
    consoleText: KERNEL_BOOT,
    tailLineCount: 3,
  };

  it('includes the headline, elapsed time, and stage', () => {
    const text = formatUpFailure(base);
    expect(text).toContain('SSH wait failed — diagnostics');
    expect(text).toContain('Elapsed: 120s (timeout 120s)');
    expect(text).toContain('Boot stage: no-output');
  });

  it('states the forward-port probe result', () => {
    expect(formatUpFailure({ ...base, portProbe: 'listening' })).toContain(
      'Forward port 2222: listening'
    );
    expect(formatUpFailure({ ...base, portProbe: 'refused' })).toContain(
      'refused (nothing is bound on the port)'
    );
  });

  it('reports a still-running pid and says the VM is left up', () => {
    expect(formatUpFailure(base)).toContain('VM process: 4242 (still running');
    expect(formatUpFailure({ ...base, pid: null })).toContain('not found');
  });

  it('shows the last console lines under the console path', () => {
    const text = formatUpFailure(base);
    expect(text).toContain('vm-console.log');
    expect(text).toContain('| drone-vm login:');
    // tailLineCount = 3: the last three non-empty lines only.
    expect(text).toContain(
      '| [    1.316000] systemd[1]: Started OpenBSD Secure Shell server.'
    );
    expect(text).not.toContain('Linux version 6.12.122');
  });

  it('names the next-step commands', () => {
    const text = formatUpFailure(base);
    expect(text).toContain('pnpm vm:down');
    expect(text).toContain('pnpm vm:up');
    expect(text).toContain('pnpm vm:bake');
  });

  it('uses a custom headline and omits the elapsed line when timeoutMs is 0', () => {
    const text = formatUpFailure({
      ...base,
      headline:
        'The VM is already running, but SSH is not accepting connections yet.',
      timeoutMs: 0,
      elapsedMs: 0,
    });
    expect(text).toContain(
      'The VM is already running, but SSH is not accepting connections yet.'
    );
    expect(text).not.toContain('Elapsed:');
    // The "(timeout Ns)" parenthetical must go with it; prose in the
    // next-steps section may legitimately still say "timeout".
    expect(text).not.toContain('(timeout');
  });

  it('says the console log is empty when it has no lines', () => {
    expect(formatUpFailure({ ...base, consoleText: '' })).toContain(
      '(the console log is empty)'
    );
  });

  it('tells the operator a panicking guest will not recover', () => {
    const text = formatUpFailure({
      ...base,
      boot: classifyBootStage(
        `${KERNEL_BOOT}\nKernel panic - not syncing: Attempted to kill init!`
      ),
    });
    expect(text).toContain('will not recover');
    expect(text).toContain('pnpm vm:reset');
    expect(text).not.toContain('Wait ~30s');
  });

  it('tells the operator a healthy guest points at the forward', () => {
    const text = formatUpFailure({
      ...base,
      boot: classifyBootStage(KERNEL_BOOT),
    });
    expect(text).toContain('the fault is in the forward or the network path');
  });
});

describe('formatDuration', () => {
  it('formats sub-second values in milliseconds', () => {
    expect(formatDuration(1)).toBe('1ms');
    expect(formatDuration(250)).toBe('250ms');
  });

  it('formats whole seconds above one second', () => {
    expect(formatDuration(1000)).toBe('1s');
    expect(formatDuration(120340)).toBe('120s');
  });
});

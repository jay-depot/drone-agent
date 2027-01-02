// Pure diagnostics for a failed `vm:up`. No imports: everything here is
// unit-testable without stubbing the network or the filesystem.

// Classify how far the guest booted, from its serial console text.
export function classifyBootStage(text) {
  if (!text || !text.trim()) {
    return {
      stage: 'no-output',
      detail:
        'The serial console produced no output. The guest likely never started (check the QEMU command and the base image).',
    };
  }
  if (/kernel panic/i.test(text)) {
    return {
      stage: 'kernel-panic',
      detail: 'The guest kernel panicked. See the console lines below.',
    };
  }
  if (!/linux version \d/i.test(text)) {
    return {
      stage: 'pre-kernel',
      detail:
        'The guest never reached the kernel (firmware or GRUB output only).',
    };
  }
  if (!/systemd\[1\]/i.test(text) && !/reached target/i.test(text)) {
    return {
      stage: 'kernel',
      detail:
        'The guest kernel started, but userspace (systemd) has not come up yet. The boot is slow or stuck.',
    };
  }
  if (!/sshd|secure shell/i.test(text)) {
    return {
      stage: 'userspace',
      detail:
        'Guest userspace is up, but sshd has not started yet. Keep waiting or inspect the console for service failures.',
    };
  }
  return {
    stage: 'multi-user',
    detail:
      'The guest reached multi-user and sshd is configured, but SSH still did not answer — the host port forward or the slirp network path is the likely fault.',
  };
}

// The last non-empty lines of a console dump, oldest first.
export function lastLines(text, lineCount) {
  if (!text) return [];
  return text
    .split(/\r?\n/)
    .map(line => line.replace(/\r$/, '').trimEnd())
    .filter(line => line.trim() !== '')
    .slice(-lineCount);
}

const PORT_PROBE_LABEL = {
  listening: 'listening (the host forward is bound)',
  refused: 'refused (nothing is bound on the port)',
  timeout: 'timeout (something holds the port but does not answer)',
  error: 'unreachable (a network error occurred)',
};

// "250ms" under a second, whole seconds from there.
export function formatDuration(ms) {
  return ms < 1000 ? `${Math.round(ms)}ms` : `${Math.round(ms / 1000)}s`;
}

// Stage-specific advice. A panicking guest will never accept SSH, so
// "wait and retry" would be wrong there; a stale overlay (a re-bake replaced
// the base under it) is exactly that case.
const NEXT_STEPS = {
  'kernel-panic': [
    '  - The guest will not recover; waiting will not help.',
    '  - `pnpm vm:down`, then `pnpm vm:reset` for a fresh guest. If the base image was re-baked after the overlay was created, this panic is expected: re-baking now removes the stale overlay automatically.',
  ],
  'no-output': [
    '  - `pnpm vm:down`, then `pnpm vm:up` again. If it repeats, check the base image (`pnpm vm:bake`).',
  ],
  'pre-kernel': [
    '  - `pnpm vm:down`, then `pnpm vm:up` again. If it repeats, check the base image (`pnpm vm:bake`).',
  ],
  kernel: [
    '  - Wait ~30s and retry `pnpm vm:ssh bare` (a first boot can outwait the SSH timeout).',
    '  - `pnpm vm:down` to stop it, or `pnpm vm:reset` for a fresh guest.',
  ],
  userspace: [
    '  - Wait ~30s and retry `pnpm vm:ssh bare` (sshd starts late in the boot).',
    '  - `pnpm vm:down` to stop it, or `pnpm vm:reset` for a fresh guest.',
  ],
  'multi-user': [
    '  - The guest is healthy; the fault is in the forward or the network path. `pnpm vm:down`, then `pnpm vm:up`.',
  ],
};

function nextSteps(stage) {
  return NEXT_STEPS[stage] ?? NEXT_STEPS.kernel;
}

// Build the operator-facing failure report for a timed-out `vm:up`.
export function formatUpFailure({
  headline = 'SSH wait failed — diagnostics',
  timeoutMs,
  elapsedMs,
  boot,
  portProbe,
  sshHostPort,
  pid,
  consolePath,
  consoleText,
  tailLineCount = 10,
}) {
  const lines = [];
  lines.push(headline);
  if (timeoutMs > 0) {
    lines.push(
      `  Elapsed: ${formatDuration(elapsedMs)} (timeout ${formatDuration(timeoutMs)})`
    );
  }
  lines.push(`  Boot stage: ${boot.stage} — ${boot.detail}`);
  lines.push(
    `  Forward port ${sshHostPort}: ${PORT_PROBE_LABEL[portProbe] ?? portProbe}`
  );
  lines.push(
    pid
      ? `  VM process: ${pid} (still running — the VM is left up)`
      : '  VM process: not found'
  );
  if (consolePath) {
    lines.push(`  Serial console: ${consolePath}`);
    const tail = lastLines(consoleText, tailLineCount);
    if (tail.length > 0) {
      lines.push(`  Last console lines:`);
      for (const line of tail) lines.push(`    | ${line}`);
    } else {
      lines.push('  (the console log is empty)');
    }
  }
  lines.push('Next steps:');
  for (const step of nextSteps(boot.stage)) lines.push(step);
  return lines.join('\n');
}

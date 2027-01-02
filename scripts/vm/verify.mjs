import { classifyBootStage, lastLines } from './diagnose.mjs';
import { BAKED_SENTINEL } from './config.mjs';

// The single guest command the bake verification runs. Labeled key=value
// lines only, so the parsing stays pure and unit-testable. /home is 0755 and
// /home/bare is 0755, so the source user can stat both homes without sudo.
export function provisioningProbeCommand() {
  return [
    `printf 'marker=%s\\n' "$(test -f ${BAKED_SENTINEL} && echo 1 || echo 0)"`,
    `printf 'home-bare=%s\\n' "$(stat -c %U /home/bare 2>/dev/null)"`,
    `printf 'home-source=%s\\n' "$(stat -c %U /home/source 2>/dev/null)"`,
    `printf 'mode-source=%s\\n' "$(stat -c %a /home/source 2>/dev/null)"`,
    `printf 'npmrc-bare=%s\\n' "$(test -f /home/bare/.npmrc && echo 1 || echo 0)"`,
    `printf 'npmrc-source=%s\\n' "$(test -f /home/source/.npmrc && echo 1 || echo 0)"`,
    `printf 'profile-bare=%s\\n' "$(test -f /home/bare/.profile && echo 1 || echo 0)"`,
    `printf 'profile-source=%s\\n' "$(test -f /home/source/.profile && echo 1 || echo 0)"`,
    `printf 'loginpath-bare=%s\\n' "$(sudo -u bare -H bash -lc 'printenv PATH' 2>/dev/null)"`,
    `printf 'loginpath-source=%s\\n' "$(sudo -u source -H bash -lc 'printenv PATH' 2>/dev/null)"`,
    `printf 'node=%s\\n' "$(node -v 2>/dev/null)"`,
  ].join('; ');
}

/**
 * Parse the labeled key=value probe report into a facts record.
 * @param {string | undefined} text
 * @returns {Record<string, string>}
 */
export function parseProvisioningReport(text) {
  const facts = {};
  for (const line of (text ?? '').split(/\r?\n/)) {
    const match = /^([a-z][a-z0-9-]*)=(.*)$/.exec(line.trim());
    if (match) facts[match[1]] = match[2];
  }
  return facts;
}

// The initialized state the bake promises (D5/D7/D9/D10): the seed's last
// runcmd item ran, each user owns its home, the source home is 0700, the
// user-scope npm config exists for both users, and Node is 22.
export function evaluateProvisioning(facts) {
  const node = facts.node ?? '';
  const checks = [
    {
      label: 'the provisioning runcmd ran to completion',
      ok: facts.marker === '1',
      detail: facts.marker === '1' ? 'marker present' : 'marker missing',
    },
    {
      label: '/home/bare is owned by bare',
      ok: facts['home-bare'] === 'bare',
      detail: `owner is ${facts['home-bare'] || 'unknown'}`,
    },
    {
      label: '/home/source is owned by source',
      ok: facts['home-source'] === 'source',
      detail: `owner is ${facts['home-source'] || 'unknown'}`,
    },
    {
      label: '/home/source is mode 0700',
      ok: facts['mode-source'] === '700',
      detail: `mode is ${facts['mode-source'] || 'unknown'}`,
    },
    {
      label: '/home/bare/.npmrc exists',
      ok: facts['npmrc-bare'] === '1',
      detail: facts['npmrc-bare'] === '1' ? 'present' : 'missing',
    },
    {
      label: '/home/source/.npmrc exists',
      ok: facts['npmrc-source'] === '1',
      detail: facts['npmrc-source'] === '1' ? 'present' : 'missing',
    },
    {
      label: '/home/bare/.profile exists',
      ok: facts['profile-bare'] === '1',
      detail: facts['profile-bare'] === '1' ? 'present' : 'missing',
    },
    {
      label: '/home/source/.profile exists',
      ok: facts['profile-source'] === '1',
      detail: facts['profile-source'] === '1' ? 'present' : 'missing',
    },
    {
      label: 'a login shell has /home/bare/.local/bin on PATH',
      ok: (facts['loginpath-bare'] ?? '')
        .split(':')
        .includes('/home/bare/.local/bin'),
      detail: `login PATH is ${facts['loginpath-bare'] || 'unknown'}`,
    },
    {
      label: 'a login shell has /home/source/.local/bin on PATH',
      ok: (facts['loginpath-source'] ?? '')
        .split(':')
        .includes('/home/source/.local/bin'),
      detail: `login PATH is ${facts['loginpath-source'] || 'unknown'}`,
    },
    {
      label: 'Node.js 22 is installed',
      ok: /^v22\./.test(node),
      detail: `node -v prints ${node || 'nothing'}`,
    },
  ];
  return { ok: checks.every(check => check.ok), checks };
}

export function formatProvisioningFailure({
  evaluation,
  consolePath,
  consoleText,
  tailLineCount = 10,
}) {
  const lines = [
    'The bake verification failed — the guest is not correctly provisioned.',
  ];
  for (const check of evaluation.checks.filter(check => !check.ok)) {
    lines.push(`  - ${check.label}: ${check.detail}`);
  }
  lines.push(`  Serial console: ${consolePath}`);
  const tail = lastLines(consoleText, tailLineCount);
  if (tail.length > 0) {
    lines.push('  Last console lines:');
    for (const line of tail) lines.push(`    | ${line}`);
  }
  lines.push('Next steps:');
  lines.push(
    '  - Fix the seed (`scripts/vm/seed.mjs`) if a runcmd item is at fault, then run `pnpm vm:bake` again.'
  );
  return lines.join('\n');
}

export function formatBakeWaitFailure({
  reason,
  consolePath,
  consoleText,
  tailLineCount = 10,
}) {
  const boot = classifyBootStage(consoleText);
  const lines = [
    'The bake did not finish provisioning.',
    `  Reason: ${reason}`,
    `  Boot stage: ${boot.stage} — ${boot.detail}`,
    `  Serial console: ${consolePath}`,
  ];
  const tail = lastLines(consoleText, tailLineCount);
  if (tail.length > 0) {
    lines.push('  Last console lines:');
    for (const line of tail) lines.push(`    | ${line}`);
  }
  lines.push('Next steps:');
  lines.push(
    '  - `pnpm vm:down`, inspect the console lines above, fix the cause, and run `pnpm vm:bake` again.'
  );
  return lines.join('\n');
}

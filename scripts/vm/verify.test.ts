import { describe, expect, it } from 'vitest';
import {
  evaluateProvisioning,
  formatBakeWaitFailure,
  formatProvisioningFailure,
  parseProvisioningReport,
  provisioningProbeCommand,
} from './verify.mjs';

const GOOD_REPORT = [
  'marker=1',
  'home-bare=bare',
  'home-source=source',
  'mode-source=700',
  'npmrc-bare=1',
  'npmrc-source=1',
  'profile-bare=1',
  'profile-source=1',
  'loginpath-bare=/usr/local/bin:/usr/bin:/bin:/home/bare/.local/bin',
  'loginpath-source=/usr/local/bin:/usr/bin:/bin:/home/source/.local/bin',
  'node=v22.24.0',
  '',
].join('\n');

describe('provisioningProbeCommand', () => {
  it('probes the marker, both homes, both npmrc files, the profiles, the login PATH, and node', () => {
    const command = provisioningProbeCommand();
    expect(command).toContain('/var/lib/drone-vm-baked');
    expect(command).toContain('/home/bare');
    expect(command).toContain('/home/source');
    expect(command).toContain('.profile');
    expect(command).toContain('loginpath-bare');
    expect(command).toContain('bash -lc');
    expect(command).toContain('node -v');
  });
});

describe('parseProvisioningReport', () => {
  it('parses labeled key=value lines', () => {
    const facts = parseProvisioningReport(GOOD_REPORT);
    expect(facts.marker).toBe('1');
    expect(facts['home-source']).toBe('source');
    expect(facts['mode-source']).toBe('700');
    expect(facts.node).toBe('v22.24.0');
  });

  it('ignores unrelated output', () => {
    const facts = parseProvisioningReport('Linux drone-vm 6.12\nmarker=1\n');
    expect(facts.marker).toBe('1');
    expect(Object.keys(facts)).toEqual(['marker']);
  });

  it('returns an empty report for empty or missing text', () => {
    expect(parseProvisioningReport('')).toEqual({});
    expect(parseProvisioningReport(undefined)).toEqual({});
  });
});

describe('evaluateProvisioning', () => {
  it('accepts a correctly provisioned guest', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(GOOD_REPORT)
    );
    expect(evaluation.ok).toBe(true);
    expect(evaluation.checks.filter(check => !check.ok)).toEqual([]);
  });

  it('rejects a missing completion marker', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(GOOD_REPORT.replace('marker=1', 'marker=0'))
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.checks.find(check => !check.ok)?.label).toMatch(/runcmd/);
  });

  it('rejects a root-owned home', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace('home-source=source', 'home-source=root')
      )
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.checks.find(check => !check.ok)?.label).toContain(
      '/home/source'
    );
  });

  it('rejects a writable source home', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace('mode-source=700', 'mode-source=755')
      )
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.checks.find(check => !check.ok)?.label).toMatch(/0700/);
  });

  it('rejects a missing npmrc', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace('npmrc-source=1', 'npmrc-source=0')
      )
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.checks.filter(check => !check.ok)).toHaveLength(1);
  });

  it('rejects a missing profile', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace('profile-bare=1', 'profile-bare=0')
      )
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.checks.find(check => !check.ok)?.label).toContain(
      '/home/bare/.profile'
    );
  });

  it('rejects a login PATH without ~/.local/bin', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace(
          'loginpath-source=/usr/local/bin:/usr/bin:/bin:/home/source/.local/bin',
          'loginpath-source=/usr/local/bin:/usr/bin:/bin'
        )
      )
    );
    expect(evaluation.ok).toBe(false);
    expect(evaluation.checks.find(check => !check.ok)?.label).toMatch(
      /login shell has \/home\/source\/\.local\/bin on PATH/
    );
  });

  it('accepts ~/.local/bin at any position on the login PATH', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace(
          'loginpath-bare=/usr/local/bin:/usr/bin:/bin:/home/bare/.local/bin',
          'loginpath-bare=/home/bare/.local/bin:/usr/local/bin:/usr/bin:/bin'
        )
      )
    );
    expect(evaluation.ok).toBe(true);
  });

  it('rejects a non-Node-22 line', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace('node=v22.24.0', 'node=v20.11.0')
      )
    );
    expect(evaluation.ok).toBe(false);
  });

  it('rejects an empty report', () => {
    expect(evaluateProvisioning({}).ok).toBe(false);
  });
});

describe('formatProvisioningFailure', () => {
  it('lists only the failed checks and names the console and the fix', () => {
    const evaluation = evaluateProvisioning(
      parseProvisioningReport(
        GOOD_REPORT.replace('marker=1', 'marker=0').replace(
          'mode-source=700',
          'mode-source=755'
        )
      )
    );
    const text = formatProvisioningFailure({
      evaluation,
      consolePath: '/r/bake-console.log',
      consoleText: 'cloud-init[621]: DRONE_VM_BAKE_READY',
    });
    expect(text).toContain('not correctly provisioned');
    expect(text).toContain('runcmd');
    expect(text).toContain('0700');
    expect(text).not.toContain('/home/bare is owned');
    expect(text).toContain('/r/bake-console.log');
    expect(text).toContain('pnpm vm:bake');
  });
});

describe('formatBakeWaitFailure', () => {
  it('names the reason, the boot stage, and the console', () => {
    const text = formatBakeWaitFailure({
      reason: 'no completion record at /var/lib/cloud/data/result.json',
      consolePath: '/r/bake-console.log',
      consoleText: '[    0.000000] Linux version 6.12.122+deb13',
    });
    expect(text).toContain('did not finish provisioning');
    expect(text).toContain('no completion record');
    expect(text).toContain('Boot stage: kernel');
    expect(text).toContain('/r/bake-console.log');
  });
});

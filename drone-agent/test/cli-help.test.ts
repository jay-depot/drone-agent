import { describe, expect, it } from 'vitest';
import { parseCliInvocation } from '../src/index.js';
import { renderHelp } from '../src/cli.js';

describe('drone-agent --help', () => {
  it('returns the main help invocation for --help', () => {
    expect(parseCliInvocation(['--help'])).toMatchObject({
      kind: 'help',
      topic: 'main',
    });
  });

  it('returns the main help invocation for -h', () => {
    expect(parseCliInvocation(['-h'])).toMatchObject({
      kind: 'help',
      topic: 'main',
    });
  });

  it('returns the migrate help for `migrate --help`', () => {
    expect(parseCliInvocation(['migrate', '--help'])).toMatchObject({
      kind: 'help',
      topic: 'migrate',
    });
  });

  it('returns the migrate help for `migrate -h`', () => {
    expect(parseCliInvocation(['migrate', '-h'])).toMatchObject({
      kind: 'help',
      topic: 'migrate',
    });
  });

  it('renders main help with usage, the flag list, and the command list', () => {
    const text = renderHelp('main');
    expect(text).toContain('Usage: drone-agent');
    expect(text).toContain('-h, --help');
    expect(text).toContain('migrate [options]');
    expect(text.endsWith('\n')).toBe(true);
  });

  it('renders migrate help with usage and the migrate-only flags', () => {
    const text = renderHelp('migrate');
    expect(text).toContain('Usage: drone-migrate');
    expect(text).toContain('--backup-to');
    expect(text).toContain('-h, --help');
    // The main-help long flags must not leak into the migrate help.
    expect(text).not.toContain('--output-json');
  });

  it('still parses a positional prompt as a chat invocation', () => {
    const inv = parseCliInvocation(['summarize the diff']);
    expect(inv.kind).toBe('chat');
  });
});

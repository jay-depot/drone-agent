/**
 * Unit tests for the pure slash-command detection helpers (ADR 335).
 *
 * Covers the interceptor gate (matchSubcommandShapedLine) against every row of
 * the plan's line-vector table, plus the broad reminder gate
 * (matchFirstTokenCommand) and the reminder text builder.
 */

import { describe, expect, it } from 'vitest';
import type { DroneSlashCommand } from 'drone-core';
import {
  buildMissedCommandReminder,
  commandNames,
  matchFirstTokenCommand,
  matchSubcommandShapedLine,
} from '../src/runtime/slash-command-detection.js';

function cmd(command: string, subcommands?: string[]): DroneSlashCommand {
  return {
    command,
    description: `${command} command`,
    subcommands,
    handler: async () => true,
  };
}

const commands: DroneSlashCommand[] = [
  cmd('/checkpoint', ['create', 'restore', 'delete', 'rename', 'list']),
  cmd('/todo', ['show', 'add', 'clear']),
  cmd('/swarm-memory', ['status', 'refresh', 'session-scope']),
  cmd('/clear'),
  cmd('/help'),
  cmd('/model'),
];

describe('commandNames', () => {
  it('maps commands to bare names without the leading slash', () => {
    expect(commandNames([cmd('/a'), cmd('/b')])).toEqual(['a', 'b']);
  });
});

describe('matchSubcommandShapedLine (interceptor gate, ADR 335 D2)', () => {
  const vectors: Array<[string, string | undefined, string]> = [
    ['checkpoint create foo', '/checkpoint', 'create is declared'],
    ['checkpoint', '/checkpoint', 'bare name, subcommands declared'],
    ['checkpoint frobnicate', undefined, 'frobnicate is not declared'],
    ['clear the cache', undefined, '/clear declares no subcommands'],
    ['help me understand', undefined, '/help declares no subcommands'],
    ['todo add buy milk', '/todo', 'add is declared'],
    ['model gpt-4o', undefined, '/model declares no subcommands (v1 limit)'],
    ['swarm-memory status', '/swarm-memory', 'status is declared'],
  ];

  for (const [line, expected, reason] of vectors) {
    it(`"${line}" -> ${expected ?? 'no intercept'} (${reason})`, () => {
      expect(matchSubcommandShapedLine(line, commands)?.command).toBe(expected);
    });
  }

  it('never intercepts a line that already has a leading slash', () => {
    expect(matchSubcommandShapedLine('/checkpoint create foo', commands)).toBe(
      undefined
    );
  });

  it('ignores blank lines and surrounding whitespace', () => {
    expect(matchSubcommandShapedLine('   ', commands)).toBe(undefined);
    expect(matchSubcommandShapedLine('  checkpoint  ', commands)?.command).toBe(
      '/checkpoint'
    );
  });

  it('does not intercept an unknown command name', () => {
    expect(matchSubcommandShapedLine('nope add x', commands)).toBe(undefined);
  });
});

describe('matchFirstTokenCommand (broad reminder gate, ADR 335 D5)', () => {
  it('matches when the first token is a command name', () => {
    expect(matchFirstTokenCommand('help me understand', commands)).toBe('help');
    expect(matchFirstTokenCommand('checkpoint create foo', commands)).toBe(
      'checkpoint'
    );
  });

  it('matches a bare command name alone', () => {
    expect(matchFirstTokenCommand('todo', commands)).toBe('todo');
  });

  it('ignores the second token (broad property)', () => {
    // `frobnicate` is not a subcommand, but the gate is broad and still fires.
    expect(matchFirstTokenCommand('checkpoint frobnicate', commands)).toBe(
      'checkpoint'
    );
  });

  it('does not match ordinary prose or blank input', () => {
    expect(matchFirstTokenCommand('good morning', commands)).toBe(undefined);
    expect(matchFirstTokenCommand('   ', commands)).toBe(undefined);
  });
});

describe('buildMissedCommandReminder', () => {
  it('names the matched word and lists the session commands', () => {
    const text = buildMissedCommandReminder('help', commands);
    expect(text).toContain('# Possible missed slash command');
    expect(text).toContain('starts with the word "help"');
    expect(text).toContain('Slash commands in this session: checkpoint, todo');
    expect(text).toContain('"help" is a slash command');
  });
});

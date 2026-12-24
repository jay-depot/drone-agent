import type { DroneSlashCommand } from 'drone-core';

/** Map registered commands to their bare names (no leading slash). */
export function commandNames(commands: DroneSlashCommand[]): string[] {
  return commands.map(c => c.command.slice(1));
}

/**
 * Return the matched command when `line` is subcommand-shaped, else undefined.
 * See ADR 335 D2. Caller must pass a line with no leading slash.
 */
export function matchSubcommandShapedLine(
  line: string,
  commands: DroneSlashCommand[]
): DroneSlashCommand | undefined {
  const trimmed = line.trim();
  if (trimmed.length === 0 || trimmed.startsWith('/')) return undefined;
  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const name = tokens[0];
  const cmd = commands.find(c => c.command === `/${name}`);
  if (!cmd) return undefined;
  const subs = cmd.subcommands;
  if (!subs || subs.length === 0) return undefined;
  if (tokens.length === 1) return cmd;
  return subs.includes(tokens[1]) ? cmd : undefined;
}

/**
 * Return the matching command name when the turn's first word is a command
 * name (broad gate, ADR 335 D5), else undefined.
 */
export function matchFirstTokenCommand(
  text: string,
  commands: DroneSlashCommand[]
): string | undefined {
  const trimmed = text.trim();
  if (trimmed.length === 0) return undefined;
  const name = trimmed.split(/\s+/)[0];
  return commands.some(c => c.command === `/${name}`) ? name : undefined;
}

/** Build the one-shot reminder text (ADR 335 D5). */
export function buildMissedCommandReminder(
  name: string,
  commands: DroneSlashCommand[]
): string {
  const list = commandNames(commands).join(', ');
  return [
    '# Possible missed slash command',
    '',
    `The user's last message starts with the word "${name}". "${name}" is a slash command that the user types in the app, not a tool that you call. The user can have forgotten the leading "/".`,
    '',
    'If it is not clear that the user wants ordinary prose, ask the user to send the message again with a leading "/". Do not look for a tool with that name.',
    '',
    `Slash commands in this session: ${list}.`,
  ].join('\n');
}

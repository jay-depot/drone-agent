import type React from 'react';
import { Box, Text } from 'ink';
import type { DroneSlashCommand } from 'drone-core';
import { ChoicePicker, type ChoicePickerItem } from './ChoicePicker.js';
import { ColorTag, type DroneColorScheme } from '../theme.js';

/** The intercept choices in display order. Index maps to the selection. */
export const INTERCEPT_CHOICE_VALUES = ['run', 'send', 'cancel'] as const;
export type InterceptChoice = (typeof INTERCEPT_CHOICE_VALUES)[number];

const ITEMS = (name: string, rest: string): ChoicePickerItem[] => [
  { value: INTERCEPT_CHOICE_VALUES[0], label: `Run /${name}${rest}` },
  { value: INTERCEPT_CHOICE_VALUES[1], label: 'Send as message' },
  { value: INTERCEPT_CHOICE_VALUES[2], label: 'Cancel' },
];

/**
 * The bare-command interceptor prompt. It shows a confirm picker when a
 * slash-less line looks like a command the user forgot to prefix with `/`
 * (ADR 335 D3). Selection starts null — nothing is highlighted and Enter is
 * inert until the user chooses.
 */
export function SlashCommandInterceptPrompt({
  line,
  command,
  selection,
  scheme,
}: {
  /** The raw trimmed input line that triggered the interceptor. */
  line: string;
  /** The registered command whose bare name the line starts with. */
  command: DroneSlashCommand;
  /** Highlighted item index, or null when nothing is selected. */
  selection: number | null;
  scheme: DroneColorScheme;
}): React.JSX.Element {
  const name = command.command.slice(1);
  const rest = line.slice(name.length);
  return (
    <Box
      borderStyle="single"
      borderColor={scheme.border}
      flexDirection="column"
      paddingX={1}
    >
      <Text>
        <ColorTag
          color={scheme.primary}
        >{`Did you mean a slash command? "${line}" starts with "${name}".`}</ColorTag>
      </Text>
      <ChoicePicker
        items={ITEMS(name, rest)}
        selectedIndex={selection}
        scheme={scheme}
        footer="↑/↓ to choose · Enter to confirm · Esc to edit"
      />
    </Box>
  );
}

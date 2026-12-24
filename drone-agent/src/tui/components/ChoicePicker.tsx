import type React from 'react';
import { Box, Text } from 'ink';
import { ColorTag, type DroneColorScheme } from '../theme.js';

export type ChoicePickerItem = { value: string; label: string };

/**
 * Purely-presentational numbered choice list. `selectedIndex` is `null`
 * when nothing is highlighted (the bare-command interceptor's no-default
 * rule); `ElicitationPrompt` always passes a concrete index.
 */
export function ChoicePicker({
  items,
  selectedIndex,
  scheme,
  defaultValue,
  footer,
}: {
  items: ChoicePickerItem[];
  selectedIndex: number | null;
  scheme: DroneColorScheme;
  defaultValue?: string;
  footer?: string;
}): React.JSX.Element {
  return (
    <Box flexDirection="column">
      {items.map((item, idx) => {
        const marker = idx === selectedIndex ? '▶' : ' ';
        const def = item.value === defaultValue ? ' (default)' : '';
        return (
          <Text key={item.value}>
            <ColorTag
              color={scheme.userInput}
            >{`  ${marker} ${idx + 1}. ${item.label}${def}`}</ColorTag>
          </Text>
        );
      })}
      <Text dimColor>
        {footer ?? '↑/↓ to move, Enter to confirm, 1-9 to jump, Esc to cancel'}
      </Text>
    </Box>
  );
}

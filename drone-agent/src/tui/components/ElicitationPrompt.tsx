import type React from 'react';
/**
 * Inline UI for an active elicitation question.
 *
 * Closed-set questions show a numbered list with the current picker
 * index highlighted; freeform questions use the enhanced
 * `MultilineTextInput` component with full cursor navigation.
 */

import { Box, Text } from 'ink';
import { useState } from 'react';
import type { DroneElicitationQuestion } from 'drone-core';
import { ColorTag, type DroneColorScheme } from '../theme.js';
import { ChoicePicker } from './ChoicePicker.js';
import { MultilineTextInput } from './MultilineTextInput.js';

export function ElicitationPrompt({
  question,
  pickerIndex,
  scheme,
  onSubmit,
  columns,
}: {
  question: DroneElicitationQuestion & { uiKey: string };
  pickerIndex: number;
  scheme: DroneColorScheme;
  columns: number;
  onSubmit: (answer: string) => void;
}): React.JSX.Element {
  return (
    <Box
      borderStyle="single"
      borderColor={scheme.border}
      flexDirection="column"
      paddingX={1}
    >
      <Text>
        <ColorTag color={scheme.primary}>{question.prompt}</ColorTag>
      </Text>
      {question.freeform ? (
        <FreeformPrompt
          inputLabel={question.inputLabel ?? question.prompt}
          placeholder={question.placeholder}
          defaultValue={question.defaultValue}
          onSubmit={onSubmit}
          scheme={scheme}
          columns={columns}
        />
      ) : (
        <Box flexDirection="column">
          <ChoicePicker
            items={(question.choices ?? []).map(c => ({
              value: c.value,
              label: c.label,
            }))}
            selectedIndex={pickerIndex}
            scheme={scheme}
            defaultValue={question.defaultValue}
          />
        </Box>
      )}
    </Box>
  );
}

function FreeformPrompt({
  inputLabel,
  placeholder,
  defaultValue,
  onSubmit,
  scheme,
  columns,
}: {
  inputLabel: string;
  placeholder?: string;
  defaultValue?: string;
  onSubmit: (answer: string) => void;
  scheme: DroneColorScheme;
  columns: number;
}): React.JSX.Element {
  const [value, setValue] = useState<string>(defaultValue ?? '');
  return (
    <Box flexDirection="column">
      <Box flexDirection="row">
        <Text color={scheme.userInput}>{inputLabel} </Text>
        <Box flexGrow={1}>
          <MultilineTextInput
            value={value}
            onChange={setValue}
            onSubmit={(v: string) => {
              if (v.trim().length === 0) return;
              onSubmit(v.trim());
            }}
            columns={columns}
            focus={true}
          />
        </Box>
      </Box>
      {placeholder ? <Text dimColor>{`(e.g. ${placeholder})`}</Text> : null}
      <Text dimColor>Enter to submit, Esc to cancel</Text>
    </Box>
  );
}

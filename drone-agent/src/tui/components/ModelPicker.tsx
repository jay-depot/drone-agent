import type React from 'react';
/**
 * Hand-rolled first-run model picker.
 *
 * Renders an arrow-key-driven list of available models with type-to-filter.
 * Reaches the previously selected model on Enter. The parent receives the
 * selection via `onSelect(model)`. The picker is mounted *outside* the
 * chat TUI: `src/index.ts` renders it via `render(...).waitUntilExit()`
 * before mounting the chat.
 *
 * We hand-roll rather than pull in `ink-select-input` to keep the dep
 * list minimal. The picker is small; no need for a third-party
 * abstraction over it.
 */

import { Box, Text, useInput } from 'ink';
import { useState } from 'react';

export function ModelPicker({
  models,
  current,
  onSelect,
  headerText = 'No user config found — pick a default model.',
}: {
  models: string[];
  /** Currently active model (highlighted in the list). */
  current?: string;
  /** Called with the chosen model id, or with the existing first item if the user just presses Enter. */
  onSelect: (model: string) => void;
  headerText?: string;
}): React.JSX.Element {
  const [query, setQuery] = useState('');
  const [highlight, setHighlight] = useState<number>(() => {
    if (current === undefined) return 0;
    return Math.max(0, models.indexOf(current));
  });

  const filtered = models.filter(model =>
    model.toLowerCase().includes(query.toLowerCase())
  );
  const count = filtered.length;

  useInput((input, key) => {
    if (key.upArrow) {
      setHighlight(prev => (count === 0 ? 0 : (prev - 1 + count) % count));
      return;
    }
    if (key.downArrow) {
      setHighlight(prev => (count === 0 ? 0 : (prev + 1) % count));
      return;
    }
    if (key.return) {
      const chosen = filtered[highlight] ?? filtered[0];
      if (chosen !== undefined) {
        onSelect(chosen);
      }
      return;
    }
    if (key.backspace || key.delete) {
      setQuery(prev => prev.slice(0, -1));
      setHighlight(0);
      return;
    }
    if (input.length > 0) {
      // A digit jumps to that index only when no filter is active; otherwise
      // it is part of the filter query.
      if (query === '') {
        const num = Number.parseInt(input, 10);
        if (!Number.isNaN(num) && num >= 1 && num <= count) {
          setHighlight(num - 1);
          return;
        }
      }
      setQuery(prev => prev + input);
      setHighlight(0);
    }
  });

  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      <Text>{headerText}</Text>
      <Text> </Text>
      <Text>{`Filter: ${query}`}</Text>
      <Text>{`Available models (${count}):`}</Text>
      {filtered.map((model, index) => {
        const isHighlighted = index === highlight;
        const isCurrent = model === current;
        const cursor = isHighlighted ? '> ' : '  ';
        const tag = isCurrent ? ' (current)' : '';
        return (
          <Text key={model}>{`${cursor}[${index + 1}] ${model}${tag}`}</Text>
        );
      })}
      <Text> </Text>
      <Text>Type to filter, ↑/↓ to choose, Enter to confirm.</Text>
    </Box>
  );
}

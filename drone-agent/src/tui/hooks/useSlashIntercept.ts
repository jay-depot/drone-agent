/**
 * State holder for the bare-command interceptor.
 *
 * The App owns the key handling and the effects (dispatch, send, restore);
 * this hook only tracks the pending line, the matched command, and the
 * nullable selection index (null = nothing highlighted, per ADR 335 D3).
 */

import { useCallback, useState } from 'react';
import type { DroneSlashCommand } from 'drone-core';
import { moveSelection } from '../choice-nav.js';

export type SlashInterceptPending = {
  originalLine: string;
  command: DroneSlashCommand;
};

export function useSlashIntercept(): {
  pending: SlashInterceptPending | null;
  selection: number | null;
  isOpen: boolean;
  open: (originalLine: string, command: DroneSlashCommand) => void;
  move: (dir: 'up' | 'down', count: number) => void;
  setSelection: (index: number | null) => void;
  close: () => void;
} {
  const [pending, setPending] = useState<SlashInterceptPending | null>(null);
  const [selection, setSelection] = useState<number | null>(null);

  const open = useCallback(
    (originalLine: string, command: DroneSlashCommand) => {
      setPending({ originalLine, command });
      setSelection(null);
    },
    []
  );

  const move = useCallback((dir: 'up' | 'down', count: number) => {
    setSelection(current => moveSelection(current, dir, count));
  }, []);

  const close = useCallback(() => {
    setPending(null);
    setSelection(null);
  }, []);

  return {
    pending,
    selection,
    isOpen: pending !== null,
    open,
    move,
    setSelection,
    close,
  };
}

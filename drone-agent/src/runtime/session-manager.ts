import type {
  DroneImageContent,
  DroneSessionMessage,
  DroneSessionTurn,
  DroneToolCall,
} from 'drone-core';
import { randomUUID } from 'node:crypto';
import { getOldestNonSummaryTurns } from './turn-utils.js';
export type DroneSessionManager = {
  appendUserMessage: (content: string, images?: DroneImageContent[]) => void;
  appendAssistantMessage: (
    content: string,
    toolCalls?: DroneToolCall[]
  ) => void;
  appendToolResult: (
    toolName: string,
    content: string,
    toolCallId?: string,
    images?: DroneImageContent[]
  ) => void;
  updateLastToolResultImages: (images: DroneImageContent[]) => void;
  getMessages: () => DroneSessionMessage[];
  getTurns: () => DroneSessionTurn[];
  dropOldestNonSummaryTurns: (count: number) => DroneSessionTurn[];
  getSummaryTurns: () => DroneSessionTurn[];
  dropSummaryTurnById: (id: string) => DroneSessionTurn | null;
  dropTurnsByIds: (ids: string[]) => DroneSessionTurn[];
  /**
   * Prepend a turn at the HEAD, before the live conversation.
   *
   * The stored message role is derived from `kind`, not chosen by the caller:
   * summary turns are stored as `user` messages (lowest-authority channel,
   * wrapped in a `<session-summary>` envelope by the compaction plugin), while
   * a plain head turn remains a `system` message. Summary turns form one
   * contiguous chronological block at the head.
   */
  prependHeadTurn: (
    content: string,
    opts?: { kind?: 'summary' }
  ) => DroneSessionTurn;
  /**
   * Append restored turns verbatim, each with a fresh `randomUUID()` id.
   * Used by portable-context import; turn ids are never carried across a
   * checkpoint.
   */
  appendTurns: (
    turns: Array<{ kind?: 'summary'; messages: DroneSessionMessage[] }>
  ) => void;
  clearSession: () => void;
};

export function createSessionManager(): DroneSessionManager {
  const turns: DroneSessionTurn[] = [];

  function createTurn(
    message: DroneSessionMessage,
    kind?: 'summary'
  ): DroneSessionTurn {
    return {
      id: randomUUID(),
      messages: [message],
      kind,
    };
  }

  function appendToCurrentTurn(message: DroneSessionMessage): void {
    const currentTurn = turns.at(-1);
    if (!currentTurn) {
      turns.push(createTurn(message));
      return;
    }

    currentTurn.messages.push(message);
  }

  function flattenMessages(): DroneSessionMessage[] {
    return turns.flatMap(turn => turn.messages);
  }

  function isSummaryTurn(turn: DroneSessionTurn): boolean {
    return turn.kind === 'summary';
  }

  function dropTurnsByIdsInternal(ids: string[]): DroneSessionTurn[] {
    if (ids.length === 0) {
      return [];
    }

    const idSet = new Set(ids);
    const removed: DroneSessionTurn[] = [];
    for (let i = turns.length - 1; i >= 0; i--) {
      if (idSet.has(turns[i].id)) {
        removed.unshift(turns.splice(i, 1)[0]);
      }
    }
    return removed;
  }

  return {
    appendUserMessage: (content, images) => {
      turns.push(
        createTurn({
          role: 'user',
          content,
          images,
        })
      );
    },
    appendAssistantMessage: (content, toolCalls) => {
      turns.push(
        createTurn({
          role: 'assistant',
          content,
          toolCalls,
        })
      );
    },
    appendToolResult: (toolName, content, toolCallId, images) => {
      appendToCurrentTurn({
        role: 'tool',
        content,
        toolName,
        toolCallId,
        images,
      });
    },
    updateLastToolResultImages: images => {
      const lastTurn = turns.at(-1);
      if (lastTurn) {
        const lastToolMsg = [...lastTurn.messages]
          .reverse()
          .find(m => m.role === 'tool');
        if (lastToolMsg) {
          lastToolMsg.images = images;
        }
      }
    },
    getMessages: () => flattenMessages(),
    getTurns: () =>
      turns.map(turn => ({
        id: turn.id,
        messages: [...turn.messages],
        kind: turn.kind,
      })),
    dropOldestNonSummaryTurns: count => {
      if (count <= 0) {
        return [];
      }

      const toDrop = getOldestNonSummaryTurns(turns, count);
      return dropTurnsByIdsInternal(toDrop.map(turn => turn.id));
    },
    getSummaryTurns: () =>
      turns.filter(isSummaryTurn).map(turn => ({
        id: turn.id,
        messages: [...turn.messages],
        kind: turn.kind,
      })),
    dropSummaryTurnById: id => {
      const index = turns.findIndex(
        turn => turn.id === id && isSummaryTurn(turn)
      );
      if (index === -1) {
        return null;
      }

      const [dropped] = turns.splice(index, 1);
      return dropped;
    },
    dropTurnsByIds: dropTurnsByIdsInternal,
    prependHeadTurn: (content, opts) => {
      const kind = opts?.kind;
      // Role follows `kind`: compaction output is the agent's own recollection,
      // so it must not occupy the instruction channel. See
      // shared/session-summary-envelope.ts for the rationale.
      const role = kind === 'summary' ? 'user' : 'system';
      const turn = createTurn({ role, content }, kind);
      // Summaries form a single contiguous chronological block at the head:
      // insert after any leading summary turns instead of at index 0.
      let insertIndex = 0;
      while (insertIndex < turns.length && isSummaryTurn(turns[insertIndex])) {
        insertIndex++;
      }
      turns.splice(insertIndex, 0, turn);
      return turn;
    },
    appendTurns: restoredTurns => {
      for (const restored of restoredTurns) {
        turns.push({
          id: randomUUID(),
          messages: restored.messages.map(message => ({ ...message })),
          kind: restored.kind,
        });
      }
    },
    clearSession: () => {
      turns.length = 0;
    },
  };
}

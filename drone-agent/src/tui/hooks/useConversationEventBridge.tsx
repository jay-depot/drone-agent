/**
 * Hook that subscribes to the engine's conversation event stream and drives
 * the tail region and chat log from it.
 *
 * In-flight content (reasoning, tool calls, assistant messages) is rendered
 * as live React components in the tail region, then committed atomically to
 * the <Static> scrollback when it completes. Streaming deltas are coalesced:
 * increments accumulate in a ref and flush to `updateItem` on a fixed 60 ms
 * window, with an immediate flush on the terminal event.
 */

import { Text } from 'ink';
import { useEffect, useRef } from 'react';
import type React from 'react';
import { AssistantMessageBlock } from '../components/AssistantMessageBlock.js';
import { ReasoningBlock } from '../components/ReasoningBlock.js';
import { ToolCallProgress } from '../components/ToolCallProgress.js';
import { preview, PREVIEW_MAX } from '../shared/format.js';
import type { DroneColorScheme } from '../theme.js';
import type { ChatEntry, DroneTuiOptions, TailItem } from '../types.js';

/** Coalescing window for streamed deltas, in milliseconds. */
const STREAM_FLUSH_MS = 60;

/** Backstop ceilings for the tail region. These protect against a producer
 * that emits past its own cap (the last line of defence). */
const MAX_PROGRESS_LINES = 2000;
const MAX_PROGRESS_BYTES = 128 * 1024;
const MAX_RESULT_CHARS = 2 * 1024 * 1024;

/**
 * Keep the tail of a line buffer when it passes the line or byte ceiling.
 * The tail is kept because a tool's most recent output is the useful part.
 */
function capProgressLines(lines: string[]): string[] {
  let bytes = 0;
  for (const line of lines) bytes += line.length;
  if (lines.length <= MAX_PROGRESS_LINES && bytes <= MAX_PROGRESS_BYTES) {
    return lines;
  }
  const kept: string[] = [];
  let keptBytes = 0;
  for (let i = lines.length - 1; i >= 0; i--) {
    keptBytes += lines[i].length;
    if (kept.length >= MAX_PROGRESS_LINES || keptBytes > MAX_PROGRESS_BYTES) {
      break;
    }
    kept.unshift(lines[i]);
  }
  return [`[… ${lines.length - kept.length} earlier lines omitted]`, ...kept];
}

type AddItem = (
  kind: TailItem['kind'],
  component: React.ReactNode,
  toEntry: () => Omit<ChatEntry, 'id'>
) => string;
type UpdateItem = (
  id: string,
  component: React.ReactNode,
  toEntry: () => Omit<ChatEntry, 'id'>
) => void;

export type ConversationEventBridgeOptions = {
  engine: DroneTuiOptions['engine'];
  scheme: DroneColorScheme;
  syntaxColors?: Record<string, string>;
  codeBackground?: string;
  columns?: number;
  log: (text: string, kind?: ChatEntry['kind']) => void;
  appendEntry: (entry: Omit<ChatEntry, 'id'>) => void;
  addItem: AddItem;
  updateItem: UpdateItem;
  commitItem: (id: string) => Omit<ChatEntry, 'id'>;
  removeItem: (id: string) => void;
  clearTail: () => void;
};

export function useConversationEventBridge(
  opts: ConversationEventBridgeOptions
): void {
  const schemeRef = useRef(opts.scheme);
  schemeRef.current = opts.scheme;
  const syntaxColorsRef = useRef(opts.syntaxColors);
  syntaxColorsRef.current = opts.syntaxColors;
  const codeBackgroundRef = useRef(opts.codeBackground);
  codeBackgroundRef.current = opts.codeBackground;
  const columnsRef = useRef(opts.columns);
  columnsRef.current = opts.columns;

  const logRef = useRef(opts.log);
  logRef.current = opts.log;
  const appendEntryRef = useRef(opts.appendEntry);
  appendEntryRef.current = opts.appendEntry;
  const addItemRef = useRef(opts.addItem);
  addItemRef.current = opts.addItem;
  const updateItemRef = useRef(opts.updateItem);
  updateItemRef.current = opts.updateItem;
  const commitItemRef = useRef(opts.commitItem);
  commitItemRef.current = opts.commitItem;
  const removeItemRef = useRef(opts.removeItem);
  removeItemRef.current = opts.removeItem;
  const clearTailRef = useRef(opts.clearTail);
  clearTailRef.current = opts.clearTail;

  const currentReasoningId = useRef<string | null>(null);
  const currentReasoningText = useRef<string>('');
  const currentMessageId = useRef<string | null>(null);
  const currentMessageText = useRef<string>('');
  const currentCompactionId = useRef<string | null>(null);
  const reasoningTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const messageTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Accumulates streaming output lines per in-flight tool call, keyed by tool
  // call id. Holds the tail item id, tool name, accumulated lines, and the
  // start time so the render component can show streaming output.
  const toolProgressRef = useRef<
    Map<
      string,
      {
        id: string;
        name: string;
        lines: string[];
        args: Record<string, unknown>;
        startedAt: number;
      }
    >
  >(new Map());

  useEffect(() => {
    const cancelReasoningTimer = (): void => {
      if (reasoningTimer.current) {
        clearTimeout(reasoningTimer.current);
        reasoningTimer.current = null;
      }
    };
    const cancelMessageTimer = (): void => {
      if (messageTimer.current) {
        clearTimeout(messageTimer.current);
        messageTimer.current = null;
      }
    };

    const flushReasoning = (): void => {
      cancelReasoningTimer();
      const id = currentReasoningId.current;
      if (!id) return;
      const text = currentReasoningText.current;
      updateItemRef.current(
        id,
        <ReasoningBlock content={text} scheme={schemeRef.current} />,
        () => ({ text: `💭 ${text}`, kind: 'reasoning' })
      );
    };

    const flushMessage = (): void => {
      cancelMessageTimer();
      const id = currentMessageId.current;
      if (!id) return;
      const text = currentMessageText.current;
      updateItemRef.current(
        id,
        <AssistantMessageBlock
          content={text}
          scheme={schemeRef.current}
          syntaxColors={syntaxColorsRef.current}
          codeBackground={codeBackgroundRef.current}
        />,
        () => ({ text, kind: 'markdown' })
      );
    };

    const unregister = opts.engine.onConversationEvent?.(event => {
      const s = schemeRef.current;
      const logFn = logRef.current;
      const appendFn = appendEntryRef.current;
      const addFn = addItemRef.current;
      const updateFn = updateItemRef.current;
      const commitFn = commitItemRef.current;
      const removeFn = removeItemRef.current;
      const clearFn = clearTailRef.current;

      // Apply a finished tool result to its tail item and commit it to the
      // static zone at once. Keyed by call id, so parallel calls never
      // collide. A missing tail item (e.g. a consumer that only sees the
      // batch) is a no-op.
      const applyToolResult = (
        callId: string,
        name: string,
        args: Record<string, unknown>,
        content: string
      ): void => {
        const entry = toolProgressRef.current.get(callId);
        if (!entry || !entry.id) return;
        const safeContent =
          content.length > MAX_RESULT_CHARS
            ? `${content.slice(0, MAX_RESULT_CHARS)}\n\n[… output truncated in display]`
            : content;
        const isError = content.startsWith(name + ' failed');
        const toolDef = opts.engine.getTool(name);
        const customRender = toolDef?.renderComponent;
        const outputLines = capProgressLines(entry.lines);
        const component = customRender ? (
          (customRender({
            name,
            arguments: args,
            result: safeContent,
            status: isError ? ('error' as const) : ('done' as const),
            scheme: s as unknown,
            outputLines,
            elapsedMs: Date.now() - entry.startedAt,
            syntaxColors: syntaxColorsRef.current,
            codeBackground: codeBackgroundRef.current,
            columns: columnsRef.current,
          }) as React.ReactNode)
        ) : (
          <ToolCallProgress
            name={name}
            args={args}
            result={safeContent}
            status={isError ? 'error' : 'done'}
            scheme={s}
            outputLines={outputLines}
          />
        );
        const scrollbackText = isError
          ? safeContent
          : preview(safeContent, PREVIEW_MAX);
        updateFn(entry.id, component, () => ({
          text: isError
            ? `✗ ${name}: ${safeContent}`
            : `← ${name}: ${scrollbackText}`,
          kind: isError ? 'error' : 'toolResult',
        }));
        try {
          const committed = commitFn(entry.id);
          appendFn(committed);
        } catch {
          // Item may have been already committed; skip.
        }
        toolProgressRef.current.delete(callId);
      };

      switch (event.kind) {
        case 'reasoningDelta': {
          currentReasoningText.current += event.content;
          if (!currentReasoningId.current) {
            const id = addFn(
              'reasoning',
              <ReasoningBlock
                content={currentReasoningText.current}
                scheme={s}
              />,
              () => ({
                text: `💭 ${currentReasoningText.current}`,
                kind: 'reasoning',
              })
            );
            currentReasoningId.current = id;
          }
          if (!reasoningTimer.current) {
            reasoningTimer.current = setTimeout(
              flushReasoning,
              STREAM_FLUSH_MS
            );
          }
          break;
        }
        case 'assistantMessageDelta': {
          currentMessageText.current += event.content;
          if (!currentMessageId.current) {
            const id = addFn(
              'assistantMessage',
              <AssistantMessageBlock
                content={currentMessageText.current}
                scheme={s}
                syntaxColors={syntaxColorsRef.current}
                codeBackground={codeBackgroundRef.current}
              />,
              () => ({
                text: currentMessageText.current,
                kind: 'markdown',
              })
            );
            currentMessageId.current = id;
          }
          if (!messageTimer.current) {
            messageTimer.current = setTimeout(flushMessage, STREAM_FLUSH_MS);
          }
          break;
        }
        case 'streamReset': {
          cancelReasoningTimer();
          cancelMessageTimer();
          if (currentReasoningId.current) {
            removeFn(currentReasoningId.current);
            currentReasoningId.current = null;
          }
          currentReasoningText.current = '';
          if (currentMessageId.current) {
            removeFn(currentMessageId.current);
            currentMessageId.current = null;
          }
          currentMessageText.current = '';
          break;
        }
        case 'reasoning': {
          const trimmed = event.content.trim();
          if (trimmed.length === 0) break;
          currentReasoningText.current = trimmed;
          if (!currentReasoningId.current) {
            const id = addFn(
              'reasoning',
              <ReasoningBlock content={trimmed} scheme={s} />,
              () => ({
                text: `💭 ${currentReasoningText.current}`,
                kind: 'reasoning',
              })
            );
            currentReasoningId.current = id;
          }
          flushReasoning();
          break;
        }
        case 'toolProgress': {
          const entry = toolProgressRef.current.get(event.callId);
          if (!entry || !entry.id) break;
          entry.lines.push(event.content);
          const progressLines = capProgressLines(entry.lines);
          const toolDef = opts.engine.getTool(event.name);
          const customRender = toolDef?.renderComponent;
          const component = customRender ? (
            (customRender({
              name: event.name,
              arguments: entry.args,
              status: 'running' as const,
              scheme: s as unknown,
              outputLines: progressLines,
              elapsedMs: Date.now() - entry.startedAt,
              syntaxColors: syntaxColorsRef.current,
              codeBackground: codeBackgroundRef.current,
              columns: columnsRef.current,
            }) as React.ReactNode)
          ) : (
            <ToolCallProgress
              name={event.name}
              args={entry.args}
              status="running"
              scheme={s}
              outputLines={progressLines}
            />
          );
          updateFn(entry.id, component, () => ({
            text: `→ ${event.name}`,
            kind: 'toolCall' as const,
          }));
          break;
        }
        case 'reasoningComplete': {
          flushReasoning();
          if (currentReasoningId.current) {
            const entry = commitFn(currentReasoningId.current);
            appendFn(entry);
            currentReasoningId.current = null;
            currentReasoningText.current = '';
          }
          break;
        }
        case 'toolCallBatch': {
          for (const tc of event.toolCalls) {
            toolProgressRef.current.set(tc.callId, {
              id: '',
              name: tc.name,
              lines: [],
              args: tc.arguments,
              startedAt: Date.now(),
            });
            // Look up custom render component if registered
            const toolDef = opts.engine.getTool(tc.name);
            const customRender = toolDef?.renderComponent;
            const component = customRender ? (
              (customRender({
                name: tc.name,
                arguments: tc.arguments,
                status: 'running' as const,
                scheme: s as unknown,
                elapsedMs: 0,
                syntaxColors: syntaxColorsRef.current,
                codeBackground: codeBackgroundRef.current,
                columns: columnsRef.current,
              }) as React.ReactNode)
            ) : (
              <ToolCallProgress
                name={tc.name}
                args={tc.arguments}
                status="running"
                scheme={s}
              />
            );

            const id = addFn('toolCall', component, () => ({
              text: `→ ${tc.name}(${preview(JSON.stringify(tc.arguments), PREVIEW_MAX)})`,
              kind: 'toolCall',
            }));
            const entry = toolProgressRef.current.get(tc.callId);
            if (entry) entry.id = id;
          }
          break;
        }
        case 'toolResult': {
          applyToolResult(
            event.callId,
            event.name,
            event.arguments,
            event.content
          );
          break;
        }
        case 'toolResultBatch': {
          // Fallback for consumers that only observe the batch: the per-call
          // `toolResult` events normally commit each item as it finishes, so
          // this only handles items still in the tail. The batch carries no
          // call id, so match remaining tail items by tool name.
          const consumed = new Set<string>();
          for (const result of event.results) {
            const match = [...toolProgressRef.current.entries()].find(
              ([callId, entry]) =>
                !consumed.has(callId) && entry.name === result.name && entry.id
            );
            if (match) {
              consumed.add(match[0]);
              applyToolResult(
                match[0],
                result.name,
                result.arguments,
                result.content
              );
            }
          }
          break;
        }
        case 'assistantMessage': {
          currentMessageText.current = event.content;
          if (!currentMessageId.current) {
            const id = addFn(
              'assistantMessage',
              <AssistantMessageBlock
                content={event.content}
                scheme={s}
                syntaxColors={syntaxColorsRef.current}
                codeBackground={codeBackgroundRef.current}
              />,
              () => ({
                text: currentMessageText.current,
                kind: 'markdown',
              })
            );
            currentMessageId.current = id;
          }
          flushMessage();
          break;
        }
        case 'assistantMessageComplete': {
          flushMessage();
          if (currentMessageId.current) {
            const entry = commitFn(currentMessageId.current);
            appendFn(entry);
            currentMessageId.current = null;
            currentMessageText.current = '';
          }
          break;
        }
        case 'compaction': {
          if (event.status === 'started') {
            // Clear any previous compaction item that wasn't committed
            if (currentCompactionId.current) {
              try {
                const entry = commitFn(currentCompactionId.current);
                appendFn(entry);
              } catch {
                // Already committed or removed
              }
            }
            const id = addFn(
              'compaction',
              <Text color={s.compaction}>📦 {event.message}</Text>,
              () => ({
                text: `📦 ${event.message}`,
                kind: 'compaction',
              })
            );
            currentCompactionId.current = id;
          } else {
            // 'completed' or 'failed' — update and commit
            if (currentCompactionId.current) {
              updateFn(
                currentCompactionId.current,
                <Text color={s.compaction}>📦 {event.message}</Text>,
                () => ({
                  text: `📦 ${event.message}`,
                  kind: 'compaction',
                })
              );
              try {
                const entry = commitFn(currentCompactionId.current);
                appendFn(entry);
              } catch {
                // Already committed or removed
              }
              currentCompactionId.current = null;
            } else {
              // No tail item to update — just log directly
              logFn(`📦 ${event.message}`, 'compaction');
            }
          }
          break;
        }
        case 'error': {
          // Clear any in-flight tail items on error
          cancelReasoningTimer();
          cancelMessageTimer();
          clearFn();
          currentReasoningId.current = null;
          currentReasoningText.current = '';
          toolProgressRef.current.clear();
          currentMessageId.current = null;
          currentMessageText.current = '';
          currentCompactionId.current = null;
          logFn(`Error: ${event.message}`, 'error');
          break;
        }
        case 'notice': {
          logFn(event.content, 'notice');
          break;
        }
        case 'aside': {
          // Commit immediately (no tail item) so the side-query cannot
          // collide with a streaming main reply.
          appendFn({
            text: `${event.question}\n${event.answer}`,
            kind: 'aside',
          });
          break;
        }
      }
    });
    return () => {
      unregister?.();
      cancelReasoningTimer();
      cancelMessageTimer();
    };
  }, [opts.engine]);
}

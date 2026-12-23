import { Text } from 'ink';
import type { ReactNode } from 'react';
import type { DroneColorScheme } from '../theme.js';
import type { ToolRenderState } from 'drone-core';
import { Markdown } from './Markdown.js';
import { preview, summarizeText } from '../shared/format.js';

const DIVIDER = '\n\n─────────────────────────────────────\n\n';

/** Maximum result lines rendered in the done/error paths. */
const MAX_RESULT_LINES = 15;

/** How many recent activity lines to show while the subagent runs. */
const MAX_ACTION_LINES = 5;

/** Maximum characters shown in the block header title. */
const HEADER_MAX = 80;

function parseAction(line: string): { kind: string; content: string } {
  const colonIdx = line.indexOf(':');
  if (colonIdx === -1) return { kind: 'unknown', content: line };
  return { kind: line.slice(0, colonIdx), content: line.slice(colonIdx + 1) };
}

function extractResult(json: string): string {
  try {
    const parsed = JSON.parse(json);
    if (typeof parsed.result === 'string') return parsed.result;
    if (typeof parsed.error === 'string') return parsed.error;
    return json;
  } catch {
    return json;
  }
}

function formatElapsed(ms: number): string {
  const totalSeconds = Math.floor(ms / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes === 0) return `${seconds}s`;
  return `${minutes}m ${seconds}s`;
}

/**
 * Pick the header text: the `title` argument if the model sent one, else the
 * first line of the `task`, capped to one short header line.
 */
export function deriveHeaderTitle(args: Record<string, unknown>): string {
  const raw =
    typeof args.title === 'string' && args.title.trim()
      ? args.title
      : typeof args.task === 'string'
        ? args.task.split('\n')[0]
        : '';
  return preview(raw, HEADER_MAX);
}

/**
 * Render one recent action on exactly one terminal row. The text is flattened
 * with `preview()` first, so an embedded newline cannot add a row, and
 * `wrap="truncate-end"` stops a width-driven wrap. `Markdown` is not used here:
 * it creates one row per block, so it would reflow the queue.
 */
function renderAction(
  action: { kind: string; content: string },
  scheme: DroneColorScheme,
  key: number
): ReactNode {
  const text = preview(action.content);
  switch (action.kind) {
    case 'reasoning':
      return (
        <Text key={key} color={scheme.reasoning} wrap="truncate-end">
          {text}
        </Text>
      );
    case 'tool':
      return (
        <Text key={key} color={scheme.toolCall} wrap="truncate-end">
          ⚡ {text}
        </Text>
      );
    case 'msg':
      return (
        <Text key={key} color={scheme.info} wrap="truncate-end">
          {text}
        </Text>
      );
    case 'done':
      return (
        <Text key={key} color={scheme.info} wrap="truncate-end">
          ✓ {text}
        </Text>
      );
    case 'error':
      return (
        <Text key={key} color={scheme.error} wrap="truncate-end">
          ✗ {text}
        </Text>
      );
    default:
      return (
        <Text key={key} wrap="truncate-end">
          {text}
        </Text>
      );
  }
}

export function SubagentDispatchBlock({
  state,
}: {
  state: ToolRenderState;
}): ReactNode {
  const scheme = state.scheme as DroneColorScheme;
  const persona =
    typeof state.arguments.persona === 'string'
      ? state.arguments.persona
      : undefined;
  const title = deriveHeaderTitle(state.arguments);

  const elapsed =
    state.status === 'running' && typeof state.elapsedMs === 'number'
      ? ` (${formatElapsed(state.elapsedMs)})`
      : '';

  const indicator =
    state.status === 'running' ? '…' : state.status === 'error' ? '✗' : '✓';
  const headerColor = state.status === 'error' ? scheme.error : scheme.info;
  const header = `subagent__dispatch${persona ? ` - ${persona}` : ''}${
    title ? ` · ${title}` : ''
  }`;

  const recentActions = (state.outputLines ?? [])
    .slice(-MAX_ACTION_LINES)
    .map(parseAction);

  return (
    <>
      <Text color={headerColor} wrap="wrap">
        {indicator} {header}
        {elapsed}
      </Text>
      {state.status !== 'running' && <Text>{DIVIDER}</Text>}
      {state.status === 'running' &&
        recentActions.map((action, i) => renderAction(action, scheme, i))}
      {state.status === 'done' && (
        <Markdown color={scheme.info}>
          {summarizeText(extractResult(state.result ?? ''), MAX_RESULT_LINES)}
        </Markdown>
      )}
      {state.status === 'error' && (
        <Text color={scheme.error} wrap="wrap">
          {summarizeText(state.result ?? 'Subagent failed', MAX_RESULT_LINES)}
        </Text>
      )}
      <Text>{'\n'}</Text>
    </>
  );
}

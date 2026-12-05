import { Text } from 'ink';
import type { ReactNode } from 'react';
import type { DroneColorScheme } from '../theme.js';
import type { ToolRenderState } from 'drone-core';
import { Markdown } from './Markdown.js';

const DIVIDER = '\n\n─────────────────────────────────────\n\n';

/** How many recent activity lines to show while the subagent runs. */
const MAX_ACTION_LINES = 5;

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

function renderAction(
  action: { kind: string; content: string },
  scheme: DroneColorScheme,
  key: number
): ReactNode {
  switch (action.kind) {
    case 'reasoning':
      return (
        <Text key={key} color={scheme.reasoning} wrap="wrap">
          {action.content}
        </Text>
      );
    case 'tool':
      return (
        <Text key={key} color={scheme.toolCall} wrap="wrap">
          ⚡ {action.content}
        </Text>
      );
    case 'msg':
      return (
        <Text key={key} color={scheme.info} wrap="wrap">
          {action.content}
        </Text>
      );
    case 'done':
      return (
        <Markdown key={key} color={scheme.info}>
          {action.content}
        </Markdown>
      );
    case 'error':
      return (
        <Text key={key} color={scheme.error} wrap="wrap">
          ✗ {action.content}
        </Text>
      );
    default:
      return (
        <Text key={key} wrap="wrap">
          {action.content}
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
  const task =
    typeof state.arguments.task === 'string' ? state.arguments.task : '';

  const elapsed =
    state.status === 'running' && typeof state.elapsedMs === 'number'
      ? ` (${formatElapsed(state.elapsedMs)})`
      : '';

  const indicator =
    state.status === 'running' ? '…' : state.status === 'error' ? '✗' : '✓';
  const headerColor = state.status === 'error' ? scheme.error : scheme.info;
  const header = `subagent__dispatch${persona ? ` - ${persona}` : ''}`;

  const recentActions = (state.outputLines ?? [])
    .slice(-MAX_ACTION_LINES)
    .map(parseAction);

  return (
    <>
      <Text color={headerColor} wrap="wrap">
        {indicator} {header}
        {elapsed}
      </Text>
      <Markdown color={scheme.info}>{task}</Markdown>
      <Text>{DIVIDER}</Text>
      {state.status === 'running' &&
        recentActions.map((action, i) => renderAction(action, scheme, i))}
      {state.status === 'done' && (
        <Markdown color={scheme.info}>
          {extractResult(state.result ?? '')}
        </Markdown>
      )}
      {state.status === 'error' && (
        <Text color={scheme.error} wrap="wrap">
          {state.result ?? 'Subagent failed'}
        </Text>
      )}
      <Text>{'\n'}</Text>
    </>
  );
}

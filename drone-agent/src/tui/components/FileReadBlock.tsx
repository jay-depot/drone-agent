import { Text } from 'ink';
import type { ReactNode } from 'react';
import type { DroneColorScheme } from '../theme.js';
import type { ToolRenderState } from 'drone-core';
import { summarizeText, tryParseJson } from '../shared/format.js';
import {
  lowlight,
  SYNTAX_COLORS,
  renderHighlightedTree,
  extToLang,
} from '../shared/syntax-highlight.js';

const MAX_PREVIEW_LINES = 21;
const ELIDE_HEAD = 10;
const ELIDE_TAIL = 10;
const MAX_FALLBACK_LINES = 15;

function previewLines(content: string): { lines: string[]; elided: boolean } {
  const lines = content.split('\n');
  if (lines.length <= MAX_PREVIEW_LINES) {
    return { lines, elided: false };
  }
  return {
    lines: [...lines.slice(0, ELIDE_HEAD), '...', ...lines.slice(-ELIDE_TAIL)],
    elided: true,
  };
}

function highlightCode(
  code: string,
  lang: string,
  codeBackground: string,
  syntaxColors: Record<string, string>,
  columns: number | undefined
): ReactNode {
  if (code.length === 0) return null;
  try {
    const tree = lowlight.highlight(lang, code);
    return renderHighlightedTree(tree, codeBackground, syntaxColors, columns);
  } catch {
    return <Text color="white">{code}</Text>;
  }
}

export function FileReadBlock({
  state,
}: {
  state: ToolRenderState;
}): ReactNode {
  const scheme = state.scheme as DroneColorScheme;

  const indicator =
    state.status === 'running' ? '…' : state.status === 'error' ? '✗' : '✓';

  if (state.status === 'running') {
    const path =
      typeof state.arguments.path === 'string' ? state.arguments.path : '';
    return (
      <Text color={scheme.toolCall} wrap="wrap">
        {`${indicator} file__read ${path}`}
      </Text>
    );
  }

  if (state.status === 'error') {
    return (
      <Text color={scheme.error} wrap="wrap">
        {`✗ ${state.name}: ${summarizeText(state.result ?? '', MAX_FALLBACK_LINES)}`}
      </Text>
    );
  }

  const result = state.result ?? '';
  const parsed = tryParseJson(result);
  if (!parsed) {
    return (
      <Text color={scheme.toolResult} wrap="wrap">
        {`✓ ${summarizeText(result, MAX_FALLBACK_LINES)}`}
      </Text>
    );
  }

  const path = typeof parsed.path === 'string' ? parsed.path : '';
  const totalLines =
    typeof parsed.totalLines === 'number' ? parsed.totalLines : 0;
  const startLine = typeof parsed.startLine === 'number' ? parsed.startLine : 1;
  const endLine = typeof parsed.endLine === 'number' ? parsed.endLine : 0;
  const content = typeof parsed.content === 'string' ? parsed.content : '';

  const header = `✓ file__read ${path} (${startLine}–${endLine} of ${totalLines} lines)`;

  const preview = previewLines(content);
  const head = preview.elided
    ? preview.lines.slice(0, ELIDE_HEAD)
    : preview.lines;
  const tail = preview.elided ? preview.lines.slice(ELIDE_HEAD + 1) : [];

  const ext = path.split('.').pop() ?? '';
  const lang = extToLang(ext);
  const syntaxColors = (state.syntaxColors ?? SYNTAX_COLORS) as Record<
    string,
    string
  >;
  const codeBg = state.codeBackground ?? 'gray';

  return (
    <>
      <Text color={scheme.toolResult} wrap="wrap">
        {header}
      </Text>
      {highlightCode(
        head.join('\n'),
        lang,
        codeBg,
        syntaxColors,
        state.columns
      )}
      {preview.elided && <Text color="gray">{'...'}</Text>}
      {highlightCode(
        tail.join('\n'),
        lang,
        codeBg,
        syntaxColors,
        state.columns
      )}
      <Text>{'\n'}</Text>
    </>
  );
}

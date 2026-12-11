/**
 * Tests for the SubagentDispatchBlock custom render component.
 */

import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import {
  SubagentDispatchBlock,
  deriveHeaderTitle,
} from '../src/tui/components/SubagentDispatchBlock.js';
import { DEFAULT_GRAYSCALE_SCHEME } from '../src/tui/theme.js';
import type { ToolRenderState } from 'drone-core';

const scheme = DEFAULT_GRAYSCALE_SCHEME;

function makeState(overrides: Partial<ToolRenderState> = {}): ToolRenderState {
  return {
    name: 'subagent__dispatch',
    arguments: {},
    status: 'done',
    scheme: scheme as unknown,
    ...overrides,
  };
}

describe('SubagentDispatchBlock', () => {
  it('shows running state with task and persona', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Search the codebase for TODO comments',
        persona: 'explore',
      },
      status: 'running',
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('…');
    expect(frame).toContain('subagent__dispatch - explore');
    expect(frame).toContain('Search the codebase for TODO comments');
  });

  it('shows running state with task and no persona', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Do something',
      },
      status: 'running',
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('…');
    expect(frame).toContain('subagent__dispatch');
    expect(frame).not.toContain('subagent__dispatch -');
  });

  it('shows reasoning as last action while running', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Analyze the code',
        persona: 'explore',
      },
      status: 'running',
      outputLines: ['reasoning:Looking for patterns in the codebase...'],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('Looking for patterns in the codebase...');
  });

  it('shows tool call as last action while running', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Search the code',
        persona: 'explore',
      },
      status: 'running',
      outputLines: ['tool:search__text(pattern: "TODO")'],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('⚡');
    expect(frame).toContain('search__text(pattern: "TODO")');
  });

  it('shows assistant message as last action while running', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Review the code',
        persona: 'review',
      },
      status: 'running',
      outputLines: ['msg:I found 3 issues in the codebase.'],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('I found 3 issues in the codebase.');
  });

  it('shows done state with result rendered as markdown', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Find all exports',
        persona: 'explore',
      },
      status: 'done',
      result: JSON.stringify({
        result: 'Found **5 exports** in the codebase.',
        exitCode: 0,
      }),
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('✓');
    expect(frame).toContain('subagent__dispatch - explore');
    expect(frame).toContain('Find all exports');
    expect(frame).toContain('─────────────────────────────────────');
    expect(frame).toContain('Found');
    expect(frame).toContain('5 exports');
    expect(frame).toContain('in the codebase.');
  });

  it('shows done state with error result', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Do something',
      },
      status: 'done',
      result: JSON.stringify({
        error: 'Subagent timed out',
        timedOut: true,
        exitCode: null,
      }),
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('✓');
    expect(frame).toContain('Subagent timed out');
  });

  it('shows error state', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Do something dangerous',
      },
      status: 'error',
      result: 'subagent__dispatch failed: subagent crashed',
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('✗');
    expect(frame).toContain('subagent__dispatch');
    expect(frame).toContain('subagent crashed');
  });

  it('shows error state with fallback message when no result', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Do something',
      },
      status: 'error',
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('✗');
    expect(frame).toContain('Subagent failed');
  });

  it('shows last action as the most recent output line', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Search and analyze',
        persona: 'explore',
      },
      status: 'running',
      outputLines: [
        'reasoning:First, I will search for patterns...',
        'tool:search__text(pattern: "TODO")',
        'msg:Found 10 TODO comments. Now analyzing...',
      ],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    // Should show the most recent activity, including the last action.
    expect(frame).toContain('Found 10 TODO comments. Now analyzing...');
    // Recent activity is shown as a short window, not just the last line.
    expect(frame).toContain('First, I will search for patterns...');
  });

  it('shows a bounded window of recent actions while running', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: { task: 'Long run' },
      status: 'running',
      outputLines: Array.from({ length: 10 }, (_, i) => `msg:action ${i}`),
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    // The last few lines are shown; the earliest are dropped.
    expect(frame).toContain('action 9');
    expect(frame).toContain('action 5');
    expect(frame).not.toContain('action 0');
  });

  it('shows an elapsed-time indicator while running', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: { task: 'Wait for it' },
      status: 'running',
      elapsedMs: 65_000,
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('1m 5s');
  });

  it('does not show an elapsed-time indicator when done', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: { task: 'Finished' },
      status: 'done',
      elapsedMs: 65_000,
      result: JSON.stringify({ result: 'all done' }),
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).not.toContain('1m 5s');
  });

  it('shows error as last action while running', () => {
    const state = makeState({
      name: 'subagent__dispatch',
      arguments: {
        task: 'Process data',
        persona: 'explore',
      },
      status: 'running',
      outputLines: ['error:LLM API quota exceeded'],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('✗');
    expect(frame).toContain('LLM API quota exceeded');
  });

  it('shows the title argument instead of the task while running', () => {
    const state = makeState({
      arguments: {
        title: 'Find TODOs',
        task: 'Search the codebase for TODO comments',
      },
      status: 'running',
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('· Find TODOs');
    expect(frame).not.toContain('Search the codebase');
  });

  it('falls back to the first task line when no title is given', () => {
    const state = makeState({
      arguments: {
        task: 'Short first line\nanother line that the block must not show',
      },
      status: 'running',
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame();
    expect(frame).toContain('Short first line');
    expect(frame).not.toContain('another line');
  });

  it('shows the rule only in the terminal states', () => {
    const running = makeState({
      arguments: { task: 'Do it' },
      status: 'running',
    });
    const runningFrame = render(
      <SubagentDispatchBlock state={running} />
    ).lastFrame();
    expect(runningFrame).not.toContain('─────');

    const done = makeState({
      arguments: { task: 'Do it' },
      status: 'done',
      result: JSON.stringify({ result: 'done' }),
    });
    const doneFrame = render(
      <SubagentDispatchBlock state={done} />
    ).lastFrame();
    expect(doneFrame).toContain('─────');
  });

  it('keeps a multiline action on one row while running', () => {
    const state = makeState({
      arguments: { task: 'Analyze' },
      status: 'running',
      outputLines: ['msg:alpha BRAVO\ncharlie DELTA'],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame() ?? '';
    const bravoRow = frame.split('\n').find(l => l.includes('BRAVO'));
    expect(bravoRow).toBeDefined();
    expect(bravoRow).toContain('DELTA');
  });

  it('cuts a long action to one row while running', () => {
    const state = makeState({
      arguments: { task: 'Analyze' },
      status: 'running',
      outputLines: ['msg:' + 'x'.repeat(300) + ' ENDMARKER'],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame() ?? '';
    expect(frame).not.toContain('ENDMARKER');
    expect(frame.split('\n').filter(l => l.includes('xxx'))).toHaveLength(1);
  });

  it('shows the done action as one plain-text row while running', () => {
    const state = makeState({
      arguments: { task: 'Analyze' },
      status: 'running',
      outputLines: ['done:RESULT-A\nRESULT-B'],
    });
    const { lastFrame } = render(<SubagentDispatchBlock state={state} />);
    const frame = lastFrame() ?? '';
    const aRow = frame.split('\n').find(l => l.includes('RESULT-A'));
    expect(aRow).toBeDefined();
    expect(aRow).toContain('RESULT-B');
  });
});

describe('deriveHeaderTitle', () => {
  it('prefers the title argument', () => {
    expect(deriveHeaderTitle({ title: 'Find TODOs', task: 'x' })).toBe(
      'Find TODOs'
    );
  });

  it('falls back to the first task line', () => {
    expect(deriveHeaderTitle({ task: 'line one\nline two' })).toBe('line one');
  });

  it('uses the task when the title is empty', () => {
    expect(deriveHeaderTitle({ title: '  ', task: 'line one' })).toBe(
      'line one'
    );
  });

  it('caps the title at 80 characters', () => {
    expect(deriveHeaderTitle({ title: 'a'.repeat(80) + 'ZZZ' })).toBe(
      'a'.repeat(80) + '…'
    );
  });

  it('returns an empty string when no title or task is given', () => {
    expect(deriveHeaderTitle({})).toBe('');
  });
});

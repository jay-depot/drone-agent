/**
 * Tests that the tool-result render blocks summarize large payloads instead of
 * drawing them whole. Each block caps its rows and shows a count.
 */

import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { FileGlobBlock } from '../src/tui/components/FileGlobBlock.js';
import { FileListBlock } from '../src/tui/components/FileListBlock.js';
import { ConfigGetBlock } from '../src/tui/components/ConfigGetBlock.js';
import { DEFAULT_GRAYSCALE_SCHEME } from '../src/tui/theme.js';
import type { ToolRenderState } from 'drone-core';

const scheme = DEFAULT_GRAYSCALE_SCHEME;

function makeState(overrides: Partial<ToolRenderState> = {}): ToolRenderState {
  return {
    name: 'file__glob',
    arguments: {},
    status: 'done',
    scheme: scheme as unknown,
    ...overrides,
  };
}

describe('FileGlobBlock', () => {
  it('shows a summary and a truncated note when matches exceed the cap', () => {
    const matches = Array.from({ length: 30 }, (_, i) => `src/f${i}.ts`);
    const state = makeState({
      name: 'file__glob',
      result: JSON.stringify({
        pattern: '**/*.ts',
        cwd: '/repo',
        matches,
        totalMatches: 30,
        truncated: true,
      }),
    });
    const { lastFrame } = render(<FileGlobBlock state={state} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('(30 matches) — truncated');
    expect(frame).toContain('src/f0.ts');
    // The rows past the cap are not drawn.
    expect(frame).not.toContain('src/f25.ts');
  });

  it('summarizes the raw-result fallback when the JSON cannot parse', () => {
    const big = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    const state = makeState({
      name: 'file__glob',
      result: big,
      status: 'done',
    });
    const { lastFrame } = render(<FileGlobBlock state={state} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('line 0');
    expect(frame).not.toContain('line 39');
  });
});

describe('FileListBlock', () => {
  it('shows a summary and a truncated note when items exceed the cap', () => {
    const items = Array.from({ length: 30 }, (_, i) => ({
      name: `f${i}.ts`,
      type: 'file',
    }));
    const state = makeState({
      name: 'file__list',
      result: JSON.stringify({
        path: '/repo',
        items,
        totalItems: 30,
        truncated: true,
      }),
    });
    const { lastFrame } = render(<FileListBlock state={state} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('(30 items) — truncated');
    expect(frame).toContain('f0.ts');
    expect(frame).not.toContain('f25.ts');
  });

  it('shows truncated=false when everything fits', () => {
    const state = makeState({
      name: 'file__list',
      result: JSON.stringify({
        path: '/repo',
        items: [{ name: 'a.ts', type: 'file' }],
        totalItems: 1,
        truncated: false,
      }),
    });
    const { lastFrame } = render(<FileListBlock state={state} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('(1 item)');
    expect(frame).not.toContain('truncated');
  });
});

describe('ConfigGetBlock', () => {
  it('summarizes the raw-result fallback when the JSON cannot parse', () => {
    const big = Array.from({ length: 40 }, (_, i) => `line ${i}`).join('\n');
    const state = makeState({
      name: 'config__get',
      result: big,
      status: 'done',
    });
    const { lastFrame } = render(<ConfigGetBlock state={state} />);
    const frame = lastFrame() ?? '';
    expect(frame).toContain('line 0');
    expect(frame).not.toContain('line 39');
  });
});

/**
 * @vitest-environment node
 *
 * Tests for the tail-region backstop in useConversationEventBridge: a large
 * progress buffer keeps the tail, and a large result string is capped before
 * it reaches the render component.
 */

import { describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { Text } from 'ink';
import type { ReactNode } from 'react';
import type { DroneConversationEvent } from 'drone-core';
import { useConversationEventBridge } from '../src/tui/hooks/useConversationEventBridge.js';
import { DEFAULT_GRAYSCALE_SCHEME } from '../src/tui/theme.js';

type CapturedItem = {
  component: ReactNode;
  toEntry: () => unknown;
};

function makeHarness(): {
  fire: (event: DroneConversationEvent) => void;
  items: Map<string, CapturedItem>;
  unmount: () => void;
} {
  const items = new Map<string, CapturedItem>();
  let callback: ((event: DroneConversationEvent) => void) | undefined;
  let seq = 0;
  const engine = {
    onConversationEvent: (cb: (event: DroneConversationEvent) => void) => {
      callback = cb;
      return () => {
        callback = undefined;
      };
    },
    getTool: () => undefined,
  } as never;

  function Host(): ReactNode {
    useConversationEventBridge({
      engine,
      scheme: DEFAULT_GRAYSCALE_SCHEME,
      log: () => {},
      appendEntry: () => {},
      addItem: (_kind, component, toEntry) => {
        const id = `item-${seq++}`;
        items.set(id, { component, toEntry });
        return id;
      },
      updateItem: (id, component, toEntry) => {
        items.set(id, { component, toEntry });
      },
      commitItem: id => {
        items.delete(id);
        return { text: '', kind: 'toolResult' };
      },
      removeItem: id => {
        items.delete(id);
      },
      clearTail: () => {
        items.clear();
      },
    });
    return <Text>host</Text>;
  }

  const { unmount } = render(<Host />);
  return {
    fire: event => callback?.(event),
    items,
    unmount,
  };
}

describe('useConversationEventBridge backstop', () => {
  it('keeps the tail of a progress buffer that exceeds the line ceiling', () => {
    const { fire, items, unmount } = makeHarness();
    fire({
      kind: 'toolCallBatch',
      toolCalls: [{ callId: 'c1', name: 'big_tool', arguments: {} }],
    } as never);
    for (let i = 0; i < 2500; i++) {
      fire({
        kind: 'toolProgress',
        callId: 'c1',
        name: 'big_tool',
        content: `line ${i}`,
      } as never);
    }

    const item = [...items.values()].at(-1);
    const outputLines = (
      item!.component as { props: { outputLines: string[] } }
    ).props.outputLines;
    expect(outputLines[0]).toContain('earlier lines omitted');
    expect(outputLines.length).toBeLessThanOrEqual(2001);
    expect(outputLines.at(-1)).toBe('line 2499');
    unmount();
  });

  it('caps a single result string that exceeds the char ceiling', () => {
    const { fire, unmount } = makeHarness();
    fire({
      kind: 'toolCallBatch',
      toolCalls: [{ callId: 'c1', name: 'big_tool', arguments: {} }],
    } as never);

    const huge = 'x'.repeat(2 * 1024 * 1024 + 100);
    fire({
      kind: 'toolResult',
      callId: 'c1',
      name: 'big_tool',
      arguments: {},
      content: huge,
    } as never);

    // applyToolResult commits and deletes the item; capture via updateItem
    // before the delete by re-firing and reading the stored component.
    // The component is passed to updateItem, so re-run with a spy.
    const { fire: fire2, items: items2, unmount: unmount2 } = makeHarness();
    fire2({
      kind: 'toolCallBatch',
      toolCalls: [{ callId: 'c2', name: 'big_tool', arguments: {} }],
    } as never);
    let capturedResult = '';
    const originalSet = items2.set.bind(items2);
    items2.set = (id, value) => {
      const props = (value.component as { props?: { result?: string } }).props;
      if (props?.result !== undefined) capturedResult = props.result;
      return originalSet(id, value);
    };
    fire2({
      kind: 'toolResult',
      callId: 'c2',
      name: 'big_tool',
      arguments: {},
      content: huge,
    } as never);

    expect(capturedResult).toContain('[… output truncated in display]');
    expect(capturedResult.length).toBeLessThan(huge.length);
    unmount();
    unmount2();
  });
});

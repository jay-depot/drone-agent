/**
 * Integration tests for the bare-command interceptor (ADR 335 D2/D3).
 *
 * Drives the real <App> with a mock engine that registers a subcommand-bearing
 * command. A subcommand-shaped bare line must open the intercept picker and
 * must NOT send a turn. Enter with nothing selected is inert; arrow keys select
 * the first/last item; number keys commit; Esc restores the input line.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { render } from 'ink-testing-library';
import type { DroneSlashCommand } from 'drone-core';
import { App } from '../src/tui/app.js';
import {
  makeEngine,
  makeOptions,
  tick,
  typeAndSubmit,
  waitUntilFrame,
} from './tui-harness.js';

const CHECKPOINT: DroneSlashCommand = {
  command: '/checkpoint',
  description: 'Checkpoints',
  subcommands: ['create', 'restore', 'delete', 'rename', 'list'],
  handler: async () => true,
};

describe('bare-command interceptor', () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    if (cleanup) {
      cleanup();
      cleanup = null;
    }
  });

  function makeInterceptApp() {
    const sendUserMessage = vi.fn(async () => 'reply');
    const dispatch = vi.fn(async () => true);
    const engine = makeEngine({
      slashCommands: [CHECKPOINT],
      dispatchSlashCommand: dispatch,
    });
    const opts = makeOptions({
      engine,
      conversation: {
        sendUserMessage,
        clearSession: () => {},
        getEstimatedContextUsagePercent: async () => 12,
        setModel: () => {},
        getModel: () => 'llama3.1:latest',
        getReasoningLevel: () => undefined,
        setReasoningLevel: () => {},
        enqueueUserMessage: () => {},
        cancelCurrentRequest: () => {},
        getDebugSubsystems: () => [],
        enableDebugSubsystem: () => {},
        disableDebugSubsystem: () => {},
      },
    });
    const instance = render(<App {...opts} />);
    cleanup = instance.cleanup;
    return { instance, sendUserMessage, dispatch };
  }

  it('opens the picker on a subcommand-shaped line and sends NO turn', async () => {
    const { instance, sendUserMessage } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint create foo');

    const frame = await waitUntilFrame(instance, f =>
      f.includes('Did you mean a slash command?')
    );
    expect(frame).toContain('Run /checkpoint create foo');
    expect(frame).toContain('Send as message');
    expect(frame).toContain('Cancel');
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it('does NOT intercept ordinary prose', async () => {
    const { instance, sendUserMessage } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'clear the cache');

    await waitUntilFrame(instance, f => f.includes('> clear the cache'));
    const frame = instance.lastFrame() ?? '';
    expect(frame).not.toContain('Did you mean a slash command?');
    expect(sendUserMessage).toHaveBeenCalledWith('clear the cache');
  });

  it('does not intercept a line whose second token is not a declared subcommand', async () => {
    const { instance } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint frobnicate');

    await waitUntilFrame(instance, f => f.includes('> checkpoint frobnicate'));
    expect(instance.lastFrame() ?? '').not.toContain(
      'Did you mean a slash command?'
    );
  });

  it('intercepts a bare command name alone', async () => {
    const { instance } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint');

    const frame = await waitUntilFrame(instance, f =>
      f.includes('Did you mean a slash command?')
    );
    expect(frame).toContain('Run /checkpoint');
  });

  it('keeps Enter inert while nothing is selected', async () => {
    const { instance, sendUserMessage, dispatch } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint create foo');
    await waitUntilFrame(instance, f => f.includes('Did you mean a slash'));

    instance.stdin.write('\r');
    await tick();
    await tick();

    expect(dispatch).not.toHaveBeenCalled();
    expect(sendUserMessage).not.toHaveBeenCalled();
    // The picker stays open.
    expect(instance.lastFrame() ?? '').toContain('Did you mean a slash');
  });

  it('selects the first item on up from no selection', async () => {
    const { instance } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint create foo');
    await waitUntilFrame(instance, f => f.includes('Did you mean a slash'));

    instance.stdin.write('\u001b[A');
    await tick();
    const frame = instance.lastFrame() ?? '';
    const runLine = frame.split('\n').find(l => l.includes('Run /checkpoint'));
    expect(runLine).toContain('▶');
  });

  it('selects the last item on down from no selection', async () => {
    const { instance } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint create foo');
    await waitUntilFrame(instance, f => f.includes('Did you mean a slash'));

    instance.stdin.write('\u001b[B');
    await tick();
    const frame = instance.lastFrame() ?? '';
    const cancelLine = frame.split('\n').find(l => l.includes('Cancel'));
    expect(cancelLine).toContain('▶');
  });

  it('commits the first choice with the number key 1 (runs the command)', async () => {
    const { instance, dispatch, sendUserMessage } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint create foo');
    await waitUntilFrame(instance, f => f.includes('Did you mean a slash'));

    instance.stdin.write('1');
    await waitUntilFrame(instance, f => f.includes('> /checkpoint create foo'));

    expect(dispatch).toHaveBeenCalledWith(
      '/checkpoint create foo',
      expect.anything()
    );
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it('restores the input line on Esc', async () => {
    const { instance, sendUserMessage } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint create foo');
    await waitUntilFrame(instance, f => f.includes('Did you mean a slash'));

    instance.stdin.write('\u001b');
    await tick();
    await tick();

    const frame = instance.lastFrame() ?? '';
    expect(frame).not.toContain('Did you mean a slash');
    expect(frame).toContain('checkpoint create foo');
    expect(sendUserMessage).not.toHaveBeenCalled();
  });

  it('suppresses the reminder when the user picks "Send as message"', async () => {
    const { instance, sendUserMessage } = makeInterceptApp();
    await tick();

    await typeAndSubmit(instance, 'checkpoint create foo');
    await waitUntilFrame(instance, f => f.includes('Did you mean a slash'));

    // Down from no selection lands on the LAST item (Cancel); up then Down
    // walks to "Send as message" (index 1). Use number key 2 instead.
    instance.stdin.write('2');
    await waitUntilFrame(instance, f => f.includes('> checkpoint create foo'));

    expect(sendUserMessage).toHaveBeenCalledWith(
      'checkpoint create foo',
      undefined,
      undefined,
      { skipCommandHint: true }
    );
  });
});

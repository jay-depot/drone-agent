/**
 * Tests for the plugin status-alert bar.
 *
 * Two layers: the pure `collectStatusAlerts` scan (no Ink), and the real
 * `<App>` render proving the alert reaches the frame and clears when the
 * provider stops reporting it.
 */

import { afterEach, describe, expect, it } from 'vitest';
import { render } from 'ink-testing-library';
import { App } from '../src/tui/app.js';
import { collectStatusAlerts } from '../src/tui/hooks/useStatusAlerts.js';
import type { StatusAlert, StatusAlertProvider } from '../src/tui/types.js';
import { makeEngine, makeOptions, waitUntilFrame } from './tui-harness.js';

type PluginStatus = ReturnType<
  import('../src/tui/types.js').DroneTuiOptions['engine']['listPlugins']
>[number];

function plugin(id: string, enabled = true): PluginStatus {
  return {
    id,
    name: id,
    enabled,
    required: false,
    defaultEnabled: false,
  } as PluginStatus;
}

const COORDINATOR_ALERT: StatusAlert = {
  id: 'swarm-coordinator',
  severity: 'warning',
  text: 'Coordinator unreachable (coord.example:3456); swarm sync is paused.',
};

describe('collectStatusAlerts', () => {
  it('skips disabled plugins', () => {
    const engine = makeEngine({
      pluginStatuses: [plugin('swarm', false)],
      capability: () => ({ getStatusAlert: () => COORDINATOR_ALERT }),
    });
    expect(collectStatusAlerts(engine)).toEqual([]);
  });

  it('skips capabilities without getStatusAlert', () => {
    const engine = makeEngine({
      pluginStatuses: [plugin('persona')],
      capability: () => ({ getActivePersona: () => null }),
    });
    expect(collectStatusAlerts(engine)).toEqual([]);
  });

  it('returns alerts in plugin order', () => {
    const first: StatusAlertProvider = {
      getStatusAlert: () => ({ id: 'a', severity: 'warning', text: 'first' }),
    };
    const second: StatusAlertProvider = {
      getStatusAlert: () => ({ id: 'b', severity: 'error', text: 'second' }),
    };
    const engine = makeEngine({
      pluginStatuses: [plugin('one'), plugin('two')],
      capability: id => (id === 'one' ? first : second),
    });
    expect(collectStatusAlerts(engine).map(a => a.id)).toEqual(['a', 'b']);
  });

  it('omits a provider that currently reports nothing', () => {
    const engine = makeEngine({
      pluginStatuses: [plugin('swarm')],
      capability: () => ({ getStatusAlert: () => null }),
    });
    expect(collectStatusAlerts(engine)).toEqual([]);
  });
});

describe('AlertBar via App', () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    if (cleanup) {
      cleanup();
      cleanup = null;
    }
  });

  it('renders a plugin alert above the input line', async () => {
    const opts = makeOptions({
      engine: makeEngine({
        pluginStatuses: [plugin('swarm')],
        // Scope the provider to the swarm id: App also asks for the `llm`
        // capability, and returning a non-llm object for it breaks the status
        // line rather than testing anything about alerts.
        capability: id =>
          id === 'swarm'
            ? { getStatusAlert: () => COORDINATOR_ALERT }
            : undefined,
      }),
    });
    const instance = render(<App {...opts} />);
    cleanup = instance.cleanup;

    const frame = await waitUntilFrame(instance, f =>
      f.includes('Coordinator unreachable')
    );
    expect(frame).toContain('Coordinator unreachable');
    expect(frame).toContain('coord.example:3456');
  });

  it('renders no alert line when no plugin reports one', async () => {
    const opts = makeOptions({
      engine: makeEngine({
        pluginStatuses: [plugin('persona')],
        capability: () => ({ getActivePersona: () => null }),
      }),
    });
    const instance = render(<App {...opts} />);
    cleanup = instance.cleanup;

    const frame = await waitUntilFrame(instance, f => f.includes('drone>'));
    expect(frame).not.toContain('⚠');
  });

  it('clears the alert when the provider stops reporting it', async () => {
    let current: StatusAlert | null = COORDINATOR_ALERT;
    const opts = makeOptions({
      // A short poll interval keeps the clearing observable without a
      // fake-timer render race.
      alertPollMs: 20,
      engine: makeEngine({
        pluginStatuses: [plugin('swarm')],
        capability: () => ({ getStatusAlert: () => current }),
      }),
    });
    const instance = render(<App {...opts} />);
    cleanup = instance.cleanup;

    await waitUntilFrame(instance, f => f.includes('Coordinator unreachable'));

    current = null;
    const cleared = await waitUntilFrame(
      instance,
      f => !f.includes('Coordinator unreachable')
    );
    expect(cleared).not.toContain('Coordinator unreachable');
  });
});

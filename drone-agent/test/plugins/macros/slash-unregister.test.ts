import { describe, expect, it } from 'vitest';
import {
  createDefaultAgentConfig,
  type DronePluginRegistration,
} from 'drone-core';
import { RESERVED_MACRO_COMMANDS } from 'drone-core';
import { BUILT_IN_SLASH_COMMANDS } from '../../../src/runtime/builtin-commands.js';
import {
  createTestEngine,
  createTestPlugin,
  silentLogger,
} from '../../helpers.js';

type SlashRegistration = Pick<
  DronePluginRegistration,
  'registerSlashCommand' | 'unregisterSlashCommand' | 'listSlashCommands'
>;

/**
 * Boot the real engine with a single plugin whose `register` captures the
 * engine-assembled registration object, then return that object. This
 * exercises the engine's real slash-command registry, not a mock.
 */
async function captureRegistration(
  registerCommands: (registration: SlashRegistration) => void
): Promise<SlashRegistration> {
  let captured: SlashRegistration | undefined;
  const plugin = createTestPlugin({
    id: 'slash-test',
    register: registration => {
      captured = registration;
      registerCommands(registration);
    },
  });

  const engine = createTestEngine({
    plugins: [plugin],
    config: {
      ...createDefaultAgentConfig(),
      enabledPlugins: { 'slash-test': true },
    },
    logger: silentLogger(),
  });

  await engine.initialize();
  await engine.runHooks('onPluginsLoaded');

  if (!captured) throw new Error('registration was not captured');
  return captured;
}

function makeCommand(command: string) {
  return {
    command,
    description: `test command ${command}`,
    handler: async () => true,
  };
}

describe('RESERVED_MACRO_COMMANDS', () => {
  it('deep-equals the built-in slash command names, in order', () => {
    expect([...RESERVED_MACRO_COMMANDS]).toEqual(
      BUILT_IN_SLASH_COMMANDS.map(c => c.command)
    );
  });
});

describe('unregisterSlashCommand', () => {
  it('removes a registered command', async () => {
    const registration = await captureRegistration(reg => {
      reg.registerSlashCommand?.(makeCommand('/alpha'));
    });

    expect(
      registration.listSlashCommands?.().some(c => c.command === '/alpha')
    ).toBe(true);

    expect(registration.unregisterSlashCommand?.('/alpha')).toBe(true);
    expect(
      registration.listSlashCommands?.().some(c => c.command === '/alpha')
    ).toBe(false);
  });

  it('returns false for an unknown command', async () => {
    const registration = await captureRegistration(reg => {
      reg.registerSlashCommand?.(makeCommand('/alpha'));
    });

    expect(registration.unregisterSlashCommand?.('/nonexistent')).toBe(false);
    // The real command is untouched.
    expect(
      registration.listSlashCommands?.().some(c => c.command === '/alpha')
    ).toBe(true);
  });

  it('returns false when the plugin has no registered commands', async () => {
    const registration = await captureRegistration(() => {});

    expect(registration.unregisterSlashCommand?.('/anything')).toBe(false);
  });
});

describe('listSlashCommands', () => {
  it('includes both built-in and plugin commands', async () => {
    const registration = await captureRegistration(reg => {
      reg.registerSlashCommand?.(makeCommand('/plugin-cmd'));
    });

    const commands = registration.listSlashCommands?.() ?? [];
    const names = commands.map(c => c.command);

    expect(names).toContain('/plugin-cmd');
    for (const builtIn of BUILT_IN_SLASH_COMMANDS) {
      expect(names).toContain(builtIn.command);
    }
  });
});

describe('re-registration after unregister', () => {
  it('allows registering a command again after it is removed', async () => {
    const registration = await captureRegistration(reg => {
      reg.registerSlashCommand?.(makeCommand('/flip'));
    });

    expect(registration.unregisterSlashCommand?.('/flip')).toBe(true);
    expect(() =>
      registration.registerSlashCommand?.(makeCommand('/flip'))
    ).not.toThrow();

    expect(
      registration.listSlashCommands?.().filter(c => c.command === '/flip')
        .length
    ).toBe(1);
  });
});

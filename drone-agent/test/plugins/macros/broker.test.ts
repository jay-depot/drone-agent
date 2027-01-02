import { describe, expect, it, vi } from 'vitest';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import os from 'node:os';
import {
  createDefaultAgentConfig,
  parseMacroFile,
  PRECEDENCE_SWARM,
  type DroneMacroProvider,
  type DroneMacrosCapability,
  type DronePluginRegistration,
  type DroneSlashCommand,
  type DroneSlashCommandContext,
} from 'drone-core';
import { macrosPlugin } from '../../../src/plugins/macros/index.js';

type MockRegistration = {
  registration: DronePluginRegistration;
  slashCommands: Map<string, DroneSlashCommand>;
  unregistered: string[];
  warnings: string[];
  offered: DroneMacrosCapability | undefined;
  runOnPluginsLoaded: () => Promise<void>;
};

/**
 * A stand-in for the engine-assembled registration that implements the
 * slash-command registry semantics the broker depends on: register throws on
 * a duplicate, unregister removes, list returns the live set.
 */
function createMockRegistration(): MockRegistration {
  const slashCommands = new Map<string, DroneSlashCommand>();
  const unregistered: string[] = [];
  const warnings: string[] = [];
  const state: { offered?: DroneMacrosCapability } = {};
  let onPluginsLoaded: (() => Promise<void>) | undefined;

  const registration = {
    logger: {
      info: () => {},
      warn: (msg: string) => warnings.push(msg),
      error: () => {},
    },
    getConfig: () => createDefaultAgentConfig(),
    registerSlashCommand: (cmd: DroneSlashCommand) => {
      if ([...slashCommands.values()].some(c => c.command === cmd.command)) {
        throw new Error(`Slash command already registered: ${cmd.command}`);
      }
      slashCommands.set(cmd.command, cmd);
    },
    unregisterSlashCommand: (command: string) => {
      const removed = slashCommands.delete(command);
      if (removed) unregistered.push(command);
      return removed;
    },
    listSlashCommands: () => [...slashCommands.values()],
    registerHelp: () => {},
    registerWorkflow: () => {},
    offer: (cap: DroneMacrosCapability) => {
      state.offered = cap;
    },
    emitEvent: () => {},
    hooks: {
      onPluginsLoaded: (cb: () => Promise<void>) => {
        onPluginsLoaded = cb;
      },
      onSessionStart: () => {},
      onBeforePrompt: () => {},
      onAfterToolCall: () => {},
      onConversationEvent: () => {},
      onSessionClear: () => {},
      onSessionRecycle: () => {},
      onShutdown: () => {},
      onSessionSafetyTrimWillRun: () => {},
      onSessionSafetyTrimApplied: () => {},
    },
  } as unknown as DronePluginRegistration;

  return {
    registration,
    slashCommands,
    unregistered,
    warnings,
    get offered() {
      return state.offered;
    },
    runOnPluginsLoaded: async () => {
      await onPluginsLoaded?.();
    },
  };
}

const MACRO_BODY = '#! /plan Switch to plan persona\n/persona select plan\n';

async function withTempProject<T>(
  fn: (dirs: { project: string; home: string }) => Promise<T>
): Promise<T> {
  const dir = await mkdtemp(path.join(tmpdir(), 'drone-macro-broker-'));
  const project = path.join(dir, 'project');
  const home = path.join(dir, 'home');
  await mkdir(path.join(project, '.drone-agent', 'macros'), {
    recursive: true,
  });
  await mkdir(path.join(home, '.drone-agent', 'macros'), { recursive: true });
  vi.spyOn(process, 'cwd').mockReturnValue(project);
  vi.spyOn(os, 'homedir').mockReturnValue(home);
  try {
    return await fn({ project, home });
  } finally {
    vi.restoreAllMocks();
    await rm(dir, { recursive: true, force: true });
  }
}

function projectMacroPath(project: string, name: string): string {
  return path.join(project, '.drone-agent', 'macros', name);
}

function userMacroPath(home: string, name: string): string {
  return path.join(home, '.drone-agent', 'macros', name);
}

describe('macros broker', () => {
  it('registers a slash command for a disk macro', async () => {
    await withTempProject(async ({ project }) => {
      await writeFile(projectMacroPath(project, 'plan.macro'), MACRO_BODY);

      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);

      const cmd = mock.slashCommands.get('/plan');
      expect(cmd).toBeDefined();
      expect(cmd?.description).toBe('Switch to plan persona');
      // The management command is still registered.
      expect(mock.slashCommands.has('/macro')).toBe(true);
    });
  });

  it('reloadMacros picks up a newly-added .macro file', async () => {
    await withTempProject(async ({ project }) => {
      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);
      expect(mock.slashCommands.has('/later')).toBe(false);

      await writeFile(
        projectMacroPath(project, 'later.macro'),
        '#! /later Added after startup\n/persona list\n'
      );
      await mock.offered?.reloadMacros();

      expect(mock.slashCommands.has('/later')).toBe(true);
    });
  });

  it('reloadMacros unregisters a deleted .macro file command', async () => {
    await withTempProject(async ({ project }) => {
      const file = projectMacroPath(project, 'plan.macro');
      await writeFile(file, MACRO_BODY);

      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);
      expect(mock.slashCommands.has('/plan')).toBe(true);

      await rm(file);
      await mock.offered?.reloadMacros();

      expect(mock.slashCommands.has('/plan')).toBe(false);
      expect(mock.unregistered).toContain('/plan');
    });
  });

  it('a changed macro body re-registers the command with a new handler', async () => {
    await withTempProject(async ({ project }) => {
      const file = projectMacroPath(project, 'plan.macro');
      await writeFile(file, MACRO_BODY);

      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);
      const before = mock.slashCommands.get('/plan');
      expect(before?.description).toBe('Switch to plan persona');

      await writeFile(
        file,
        '#! /plan Updated description\n/persona select coder\n'
      );
      await mock.offered?.reloadMacros();

      const after = mock.slashCommands.get('/plan');
      expect(after?.description).toBe('Updated description');
      expect(after?.handler).not.toBe(before?.handler);
    });
  });

  it('skips a macro named /exit and logs a warning', async () => {
    await withTempProject(async ({ project }) => {
      await writeFile(
        projectMacroPath(project, 'exit.macro'),
        '#! /exit Should not register\n/persona list\n'
      );

      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);

      expect(mock.slashCommands.has('/exit')).toBe(false);
      expect(
        mock.warnings.some(
          w => w.includes('/exit') && w.includes('shadows a built-in')
        )
      ).toBe(true);
    });
  });

  it('resolves a shared command to the project macro (project beats user)', async () => {
    await withTempProject(async ({ project, home }) => {
      await writeFile(
        userMacroPath(home, 'plan.macro'),
        '#! /plan User version\n/persona select user\n'
      );
      await writeFile(
        projectMacroPath(project, 'plan.macro'),
        '#! /plan Project version\n/persona select project\n'
      );

      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);

      expect(mock.slashCommands.size).toBe(2);
      const macro = mock.offered?.getMacro('/plan');
      expect(macro?.description).toBe('Project version');
      expect(macro?.source).toBe('project');
      expect(mock.slashCommands.get('/plan')?.description).toBe(
        'Project version'
      );
    });
  });

  it('registerProvider adds a provider whose macros become invokable', async () => {
    await withTempProject(async () => {
      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);

      const provider: DroneMacroProvider = {
        id: 'test-provider',
        precedence: PRECEDENCE_SWARM,
        getMacros: () => [
          parseMacroFile('#! /swarm Swarm macro\n/persona list\n', 'test'),
        ],
        getMacro: command =>
          command === '/swarm'
            ? parseMacroFile('#! /swarm Swarm macro\n/persona list\n', 'test')
            : undefined,
        reloadMacros: async () => {},
      };
      mock.offered?.registerProvider(provider);

      expect(mock.offered?.getMacros().some(m => m.command === '/swarm')).toBe(
        true
      );
      expect(mock.slashCommands.has('/swarm')).toBe(true);
    });
  });

  it('unregisterProvider removes a provider and its command', async () => {
    await withTempProject(async () => {
      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);

      const provider: DroneMacroProvider = {
        id: 'test-provider',
        precedence: PRECEDENCE_SWARM,
        getMacros: () => [
          parseMacroFile('#! /swarm Swarm macro\n/persona list\n', 'test'),
        ],
        getMacro: command =>
          command === '/swarm'
            ? parseMacroFile('#! /swarm Swarm macro\n/persona list\n', 'test')
            : undefined,
        reloadMacros: async () => {},
      };
      mock.offered?.registerProvider(provider);
      expect(mock.slashCommands.has('/swarm')).toBe(true);

      mock.offered?.unregisterProvider('test-provider');

      expect(mock.offered?.getMacros().some(m => m.command === '/swarm')).toBe(
        false
      );
      expect(mock.slashCommands.has('/swarm')).toBe(false);
      expect(mock.unregistered).toContain('/swarm');
    });
  });

  it('exposes /macro providers with the provider ids', async () => {
    await withTempProject(async () => {
      const mock = createMockRegistration();
      await macrosPlugin.register(mock.registration);

      const info: string[] = [];
      const ctx = {
        args: ['providers'],
        logger: {
          info: (m: string) => info.push(m),
          warn: () => {},
          error: () => {},
        },
      } as unknown as DroneSlashCommandContext;

      await mock.slashCommands.get('/macro')?.handler(ctx);

      const output = info.join('\n');
      expect(output).toContain('macro-provider-project');
      expect(output).toContain('macro-provider-user');
      expect(output).toContain('precedence');
    });
  });
});

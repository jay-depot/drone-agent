/**
 * Asserts that every command the bare-command interceptor can act on declares
 * its literal subcommands (ADR 335 S8). The declaration is the load-bearing
 * data for the interceptor gate, so it must not silently drift from the
 * handler's branch set.
 *
 * Built-ins are read straight from BUILT_IN_SLASH_COMMANDS. Plugin commands are
 * captured by running each plugin's `register` against a capture mock, so the
 * assertion targets the real registration object, not a copy.
 */

import { describe, expect, it } from 'vitest';
import type {
  DronePlugin,
  DronePluginRegistration,
  DroneSlashCommand,
} from 'drone-core';
import { createDefaultAgentConfig } from 'drone-core';
import { BUILT_IN_SLASH_COMMANDS } from '../src/runtime/builtin-commands.js';
import { checkpointPlugin } from '../src/plugins/checkpoint/index.js';
import { todoPlugin } from '../src/plugins/todo/index.js';
import { focusPlugin } from '../src/plugins/focus.js';
import { skillsPlugin } from '../src/plugins/skills/index.js';
import { personaPlugin } from '../src/plugins/persona/index.js';
import { macrosPlugin } from '../src/plugins/macros/index.js';
import { createCompactionPlugin } from '../src/plugins/compaction/index.js';
import { createSwarmSessionCommand } from '../src/plugins/swarm/session-command.js';
import { createSwarmMemoryCommand } from '../src/plugins/swarm/slash-swarm-memory.js';
import { registerMcpCommand } from '../src/plugins/mcp/slash-command.js';
import { createSessionManager } from '../src/runtime/session-manager.js';
import { silentLogger } from './helpers.js';

/** A registration mock that captures registered slash commands. */
function makeCapture(): {
  registration: DronePluginRegistration;
  commands: DroneSlashCommand[];
} {
  const commands: DroneSlashCommand[] = [];
  const registration = {
    logger: silentLogger(),
    getConfig: () => createDefaultAgentConfig(),
    listPlugins: () => [],
    enablePlugin: async () => false,
    resolvePluginEnableClosure: () => [],
    getCliFlags: () => ({}),
    registerTool: () => {},
    registerPromptFragment: () => {},
    registerHelp: () => {},
    registerWorkflow: () => {},
    registerSlashCommand: (cmd: DroneSlashCommand) => {
      commands.push(cmd);
    },
    unregisterSlashCommand: () => true,
    listSlashCommands: () => commands,
    hooks: {
      onPluginsLoaded: () => {},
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
    emitEvent: () => {},
    offer: () => {},
    request: () => undefined,
    runWorkflow: async () => ({ toolResult: '{}' }),
    mountTool: () => undefined,
    unmountTool: () => ({ unmounted: true }),
    listMountedTools: () => [],
    requestElicitation: () => undefined,
    unregisterPluginTools: () => {},
    unregisterTool: () => {},
  } as unknown as DronePluginRegistration;
  return { registration, commands };
}

async function capturedCommand(
  plugin: DronePlugin,
  command: string
): Promise<DroneSlashCommand> {
  const { registration, commands } = makeCapture();
  await plugin.register(registration);
  const found = commands.find(c => c.command === command);
  if (!found) {
    throw new Error(`${command} was not registered`);
  }
  return found;
}

describe('subcommands declarations (ADR 335 S8)', () => {
  const builtin = (command: string): DroneSlashCommand => {
    const found = BUILT_IN_SLASH_COMMANDS.find(c => c.command === command);
    if (!found) throw new Error(`${command} is not a built-in command`);
    return found;
  };

  it('/tool declares mount, unmount', () => {
    expect(builtin('/tool').subcommands).toEqual(['mount', 'unmount']);
  });

  it('/debug declares enable, disable', () => {
    expect(builtin('/debug').subcommands).toEqual(['enable', 'disable']);
  });

  it('/checkpoint declares create, restore, delete, rename, list', async () => {
    const cmd = await capturedCommand(checkpointPlugin, '/checkpoint');
    expect(cmd.subcommands).toEqual([
      'create',
      'restore',
      'delete',
      'rename',
      'list',
    ]);
  });

  it('/todo declares show, add, clear', async () => {
    const cmd = await capturedCommand(todoPlugin, '/todo');
    expect(cmd.subcommands).toEqual(['show', 'add', 'clear']);
  });

  it('/focus declares show, set, clear', async () => {
    const cmd = await capturedCommand(focusPlugin, '/focus');
    expect(cmd.subcommands).toEqual(['show', 'set', 'clear']);
  });

  it('/skills declares list, recall, reload, create', async () => {
    const cmd = await capturedCommand(skillsPlugin, '/skills');
    expect(cmd.subcommands).toEqual(['list', 'recall', 'reload', 'create']);
  });

  it('/persona declares list, current, select, create', async () => {
    const cmd = await capturedCommand(personaPlugin, '/persona');
    expect(cmd.subcommands).toEqual(['list', 'current', 'select', 'create']);
  });

  it('/macro declares list, reload, show, providers', async () => {
    const cmd = await capturedCommand(macrosPlugin, '/macro');
    expect(cmd.subcommands).toEqual(['list', 'reload', 'show', 'providers']);
  });

  it('/compact declares show, drop', async () => {
    const plugin = createCompactionPlugin({
      sessionManager: createSessionManager(),
    });
    const cmd = await capturedCommand(plugin, '/compact');
    expect(cmd.subcommands).toEqual(['show', 'drop']);
  });

  it('/swarm-session declares list, import', () => {
    const cmd = createSwarmSessionCommand(
      'http://localhost:3457',
      () => 'current',
      { maxChunks: 5, chunkTokenBudgetPercent: 12 },
      async () => 1000
    );
    expect(cmd.subcommands).toEqual(['list', 'import']);
  });

  it('/swarm-memory declares status, refresh, session-scope', () => {
    const cmd = createSwarmMemoryCommand(
      {} as unknown as Parameters<typeof createSwarmMemoryCommand>[0]
    );
    expect(cmd.subcommands).toEqual(['status', 'refresh', 'session-scope']);
  });

  it('/mcp declares list, status, login, logout', () => {
    const { registration, commands } = makeCapture();
    registerMcpCommand(registration, {
      listServerIds: () => [],
      getServerState: () => undefined,
      getServerConfig: () => undefined,
      isAuthServer: () => false,
      reconnect: async () => {},
      requestElicitation: () => undefined,
      logger: silentLogger(),
    });
    const mcp = commands.find(c => c.command === '/mcp');
    expect(mcp?.subcommands).toEqual(['list', 'status', 'login', 'logout']);
  });
});

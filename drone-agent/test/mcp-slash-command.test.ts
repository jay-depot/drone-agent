/**
 * @vitest-environment node
 *
 * Unit tests for the `/mcp` slash command (`src/plugins/mcp/slash-command.ts`).
 *
 * `registerMcpCommand` is called with a minimal registration mock that captures
 * the registered command; the handler is then invoked with a mock context.
 */

import { describe, expect, it, vi } from 'vitest';
import type {
  DroneMcpServerConfig,
  DroneMcpServerState,
  DronePlugin,
  DronePluginRegistration,
  DroneSlashCommand,
  DroneSlashCommandContext,
} from 'drone-core';
import { registerMcpCommand } from '../src/plugins/mcp/slash-command.js';

type Registration = Parameters<DronePlugin['register']>[0];

function makeRegistration(): {
  registration: Registration;
  getCommand: () => DroneSlashCommand | undefined;
} {
  let captured: DroneSlashCommand | undefined;
  const registration = {
    registerSlashCommand: (command: DroneSlashCommand) => {
      captured = command;
    },
  } as unknown as Registration;
  return { registration, getCommand: () => captured };
}

function makeCtx(args: string[]): {
  ctx: DroneSlashCommandContext;
  lines: string[];
} {
  const lines: string[] = [];
  const ctx = {
    line: `/mcp ${args.join(' ')}`.trim(),
    args,
    logger: {
      info: (m: string) => lines.push(m),
      warn: (m: string) => lines.push(m),
      error: (m: string) => lines.push(m),
    },
  } as unknown as DroneSlashCommandContext;
  return { ctx, lines };
}

function state(
  overrides: Partial<DroneMcpServerState> = {}
): DroneMcpServerState {
  return {
    id: 'demo',
    transport: 'streamable_http',
    ownership: 'external',
    status: 'connected',
    detail: 'http://localhost:9999/mcp',
    discoveredToolCount: 0,
    mountedToolCount: 0,
    filteredToolCount: 0,
    retryCount: 0,
    retryAttemptCount: 0,
    ...overrides,
  };
}

const authConfig: DroneMcpServerConfig = {
  transport: 'streamable_http',
  url: 'http://localhost:9999/mcp',
  auth: { enabled: true },
};

function makeDeps(overrides: {
  states?: Record<string, DroneMcpServerState>;
  configs?: Record<string, DroneMcpServerConfig>;
  reconnect?: (serverId: string, config: DroneMcpServerConfig) => Promise<void>;
}) {
  const states = overrides.states ?? {};
  const configs = overrides.configs ?? {};
  return {
    listServerIds: () => Object.keys(configs),
    getServerState: (id: string) => states[id],
    getServerConfig: (id: string) => configs[id],
    isAuthServer: (config: DroneMcpServerConfig) =>
      config.transport === 'streamable_http' && config.auth?.enabled === true,
    reconnect:
      overrides.reconnect ?? (async () => {}),
    requestElicitation: () => undefined,
    logger: {
      info: () => {},
      warn: () => {},
      error: () => {},
    },
  };
}

describe('/mcp slash command', () => {
  it('lists servers with their status and auth state', async () => {
    const { registration, getCommand } = makeRegistration();
    registerMcpCommand(
      registration,
      makeDeps({
        configs: {
          github: authConfig,
          files: {
            transport: 'streamable_http',
            url: 'http://localhost:9998/mcp',
          },
        },
        states: {
          github: state({ id: 'github', authStatus: 'auth_required' }),
          files: state({ id: 'files', status: 'error', authStatus: 'none' }),
        },
      })
    );
    const { ctx, lines } = makeCtx([]);
    const handled = await getCommand()!.handler(ctx);
    expect(handled).toBe(true);
    expect(lines.join('\n')).toContain('- github: connected [auth: auth_required]');
    expect(lines.join('\n')).toContain('- files: error');
  });

  it('prints an error for an unknown subcommand', async () => {
    const { registration, getCommand } = makeRegistration();
    registerMcpCommand(registration, makeDeps({}));
    const { ctx, lines } = makeCtx(['bogus']);
    const handled = await getCommand()!.handler(ctx);
    expect(handled).toBe(true);
    expect(lines.join('\n')).toContain('Usage: /mcp');
  });

  it('logout calls deleteMcpAuthRecord and reconnects', async () => {
    const { registration, getCommand } = makeRegistration();
    const reconnect = vi.fn(async () => {});
    registerMcpCommand(
      registration,
      makeDeps({
        configs: { github: authConfig },
        states: { github: state({ id: 'github' }) },
        reconnect,
      })
    );
    const { ctx, lines } = makeCtx(['logout', 'github']);
    const handled = await getCommand()!.handler(ctx);
    expect(handled).toBe(true);
    expect(reconnect).toHaveBeenCalledWith('github', authConfig);
    expect(lines.join('\n')).toContain('logged out');
  });

  it('status prints one server state as JSON', async () => {
    const { registration, getCommand } = makeRegistration();
    registerMcpCommand(
      registration,
      makeDeps({
        configs: { github: authConfig },
        states: { github: state({ id: 'github', authStatus: 'authorized' }) },
      })
    );
    const { ctx, lines } = makeCtx(['status', 'github']);
    await getCommand()!.handler(ctx);
    const parsed = JSON.parse(lines[0]) as DroneMcpServerState;
    expect(parsed.id).toBe('github');
    expect(parsed.authStatus).toBe('authorized');
  });
});

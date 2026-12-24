import type {
  DroneElicitation,
  DroneLogger,
  DroneMcpServerConfig,
  DroneMcpServerState,
  DronePlugin,
  DroneSlashCommandContext,
} from 'drone-core';
import { deleteMcpAuthRecord } from './oauth/credentials.js';
import { runMcpAuthorize } from './oauth/flow.js';

type Registration = Parameters<DronePlugin['register']>[0];

export type McpCommandDeps = {
  listServerIds: () => string[];
  getServerState: (serverId: string) => DroneMcpServerState | undefined;
  getServerConfig: (serverId: string) => DroneMcpServerConfig | undefined;
  isAuthServer: (config: DroneMcpServerConfig) => boolean;
  reconnect: (serverId: string, config: DroneMcpServerConfig) => Promise<void>;
  requestElicitation: () => DroneElicitation | undefined;
  logger: DroneLogger;
};

function renderListLine(state: DroneMcpServerState): string {
  const auth =
    state.authStatus && state.authStatus !== 'none'
      ? ` [auth: ${state.authStatus}]`
      : '';
  return `- ${state.id}: ${state.status}${auth}`;
}

function runLogin(
  ctx: DroneSlashCommandContext,
  deps: McpCommandDeps,
  serverId: string
): Promise<boolean> {
  const config = deps.getServerConfig(serverId);
  if (!config) {
    ctx.logger.warn(`Unknown MCP server: ${serverId}`);
    return Promise.resolve(true);
  }
  if (!deps.isAuthServer(config) || config.transport !== 'streamable_http') {
    ctx.logger.warn(`MCP server ${serverId} does not use OAuth.`);
    return Promise.resolve(true);
  }
  if (!config.auth) {
    ctx.logger.warn(`MCP server ${serverId} has no OAuth configuration.`);
    return Promise.resolve(true);
  }
  const oauthConfig = config.auth;
  return (async () => {
    const result = await runMcpAuthorize({
      serverId,
      serverUrl: config.url,
      oauthConfig,
      elicitation: deps.requestElicitation(),
      logger: deps.logger,
    });
    if (result.status === 'redirect') {
      ctx.logger.info(
        `Open this URL to authorize ${serverId}, then run ` +
          `/mcp login ${serverId} --callback <full redirect URL>:\n` +
          result.authorizationUrl
      );
      return true;
    }
    await deps.reconnect(serverId, config);
    ctx.logger.info(`MCP server ${serverId} authorized.`);
    return true;
  })();
}

function runLogout(
  ctx: DroneSlashCommandContext,
  deps: McpCommandDeps,
  serverId: string
): Promise<boolean> {
  const config = deps.getServerConfig(serverId);
  if (!config) {
    ctx.logger.warn(`Unknown MCP server: ${serverId}`);
    return Promise.resolve(true);
  }
  return (async () => {
    await deleteMcpAuthRecord(serverId);
    if (deps.isAuthServer(config)) {
      await deps.reconnect(serverId, config);
    }
    ctx.logger.info(`MCP server ${serverId} logged out.`);
    return true;
  })();
}

export function registerMcpCommand(
  registration: Registration,
  deps: McpCommandDeps
): void {
  registration.registerSlashCommand({
    command: '/mcp',
    description: 'MCP servers: list, status, login, logout',
    subcommands: ['list', 'status', 'login', 'logout'],
    // Read-only subcommands run immediately while the LLM works; login and
    // logout mutate shared connection state, so they queue unless --now.
    busyBehavior: (invocation: { subcommand: string | undefined }) => {
      const sub = invocation.subcommand;
      return sub === undefined || sub === '' || sub === 'status';
    },
    handler: async ctx => {
      const subcommand = ctx.args[0] ?? '';
      const serverId = ctx.args[1];

      if (subcommand === '' || subcommand === 'list') {
        const ids = deps.listServerIds();
        if (ids.length === 0) {
          ctx.logger.info('No MCP servers configured.');
          return true;
        }
        const lines = ids
          .map(id => deps.getServerState(id))
          .filter((s): s is DroneMcpServerState => s !== undefined)
          .map(renderListLine);
        ctx.logger.info(`MCP servers:\n${lines.join('\n')}`);
        return true;
      }

      if (subcommand === 'status') {
        if (!serverId) {
          ctx.logger.warn('Usage: /mcp status <serverId>');
          return true;
        }
        const state = deps.getServerState(serverId);
        if (!state) {
          ctx.logger.warn(`Unknown MCP server: ${serverId}`);
          return true;
        }
        ctx.logger.info(JSON.stringify(state, null, 2));
        return true;
      }

      if (subcommand === 'login') {
        if (!serverId) {
          ctx.logger.warn('Usage: /mcp login <serverId> [--callback <url>]');
          return true;
        }
        const callbackFlagIndex = ctx.args.indexOf('--callback');
        if (callbackFlagIndex !== -1 && ctx.args[callbackFlagIndex + 1]) {
          const config = deps.getServerConfig(serverId);
          if (
            !config ||
            config.transport !== 'streamable_http' ||
            !config.auth
          ) {
            ctx.logger.warn(`Unknown or non-OAuth MCP server: ${serverId}`);
            return true;
          }
          const result = await runMcpAuthorize({
            serverId,
            serverUrl: config.url,
            oauthConfig: config.auth,
            callbackUrl: ctx.args[callbackFlagIndex + 1],
            logger: deps.logger,
          });
          if (result.status === 'authorized') {
            await deps.reconnect(serverId, config);
            ctx.logger.info(`MCP server ${serverId} authorized.`);
          } else {
            ctx.logger.warn(`MCP server ${serverId} is still not authorized.`);
          }
          return true;
        }
        return runLogin(ctx, deps, serverId);
      }

      if (subcommand === 'logout') {
        if (!serverId) {
          ctx.logger.warn('Usage: /mcp logout <serverId>');
          return true;
        }
        return runLogout(ctx, deps, serverId);
      }

      ctx.logger.info(
        `Usage: /mcp <subcommand> [args]
  Subcommands:
    list                     List MCP servers with status and auth state
    status <serverId>        Print one server's full state
    login <serverId>         Start the OAuth login for a server
    logout <serverId>        Remove the stored credential for a server`
      );
      return true;
    },
  });
}

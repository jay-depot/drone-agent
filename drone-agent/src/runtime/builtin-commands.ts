/**
 * Built-in slash command definitions for the drone-agent engine.
 *
 * These are registered via `registerBuiltinSlashCommand()` during engine
 * initialization, before plugins load. Plugin commands take precedence
 * over built-in commands, allowing plugins to override them.
 */

import {
  toToolResultContent,
  type DroneSlashCommand,
  type DroneSlashCommandContext,
  type DroneToolDescriptor,
} from 'drone-core';

// ── /exit, /quit ─────────────────────────────────────────────────────

const exitCommand: DroneSlashCommand = {
  command: '/exit',
  description: 'Exit the application',
  // Host-special: exits immediately even while the LLM is working (matches
  // Ctrl-C as the immediate exit path). Always runs, never queues.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    if (ctx.exit) {
      ctx.exit();
      return true;
    }
    ctx.logger.error('/exit: no exit callback available');
    return false;
  },
};

const quitCommand: DroneSlashCommand = {
  command: '/quit',
  description: 'Exit the application',
  // Same exit semantics as /exit — immediate, never queued.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    if (ctx.exit) {
      ctx.exit();
      return true;
    }
    ctx.logger.error('/quit: no exit callback available');
    return false;
  },
};

// ── /help ────────────────────────────────────────────────────────────

const helpCommand: DroneSlashCommand = {
  command: '/help',
  description: 'Show this help',
  // Read-only, instant — safe to run while the LLM is working.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    // If the host provides a printHelp function, use it.
    if (ctx.printHelp) {
      ctx.printHelp();
      return true;
    }
    // Fallback: list commands via logger.
    const commands = ctx.engine.getSlashCommands?.() ?? [];
    const lines: string[] = ['Available slash commands:'];
    for (const cmd of commands) {
      lines.push(`  ${cmd.command.padEnd(20)} ${cmd.description}`);
    }
    ctx.logger.info(lines.join('\n'));
    return true;
  },
};

// ── /clear ────────────────────────────────────────────────────────────

const clearCommand: DroneSlashCommand = {
  command: '/clear',
  description: 'Clear the session',
  handler: async (ctx: DroneSlashCommandContext) => {
    // The engine owns the clear boundary: onSessionClear hooks (outgoing
    // session intact) → mechanical clear → fresh session id → onSessionRecycle.
    if (ctx.engine.clearSession) {
      await ctx.engine.clearSession();
      ctx.logger.info('Session cleared.');
      return true;
    }
    if (ctx.conversation?.clearSession) {
      ctx.conversation.clearSession();
      ctx.logger.info('Session cleared.');
      return true;
    }
    ctx.logger.error('/clear: no clearSession callback available');
    return false;
  },
};

// ── /plugins ─────────────────────────────────────────────────────────

const pluginsCommand: DroneSlashCommand = {
  command: '/plugins',
  description: 'List enabled plugins',
  // Read-only, instant — safe to run while the LLM is working.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    const plugins = ctx.engine.listPlugins?.() ?? [];
    const lines = plugins
      .map(p => {
        const state = p.enabled ? '[enabled]' : '[disabled]';
        return `  - ${p.id} (${p.name}) ${state}`;
      })
      .join('\n');
    ctx.logger.info(`Plugins:\n${lines}`);
    return true;
  },
};

// ── /tools ────────────────────────────────────────────────────────────

const toolsCommand: DroneSlashCommand = {
  command: '/tools',
  description: 'List mounted tools (/tools --all for all registered tools)',
  // Read-only, instant — safe to run while the LLM is working.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    const showAll = ctx.args.includes('--all');

    let tools: DroneToolDescriptor[];
    if (showAll) {
      tools = ctx.engine.listAllTools?.() ?? [];
    } else {
      const mountedTools = ctx.engine.listTools?.() ?? [];
      const personaCap = ctx.engine.getCapability<{
        getFilteredTools: (
          tools: DroneToolDescriptor[]
        ) => DroneToolDescriptor[];
      }>('persona');
      tools = personaCap
        ? personaCap.getFilteredTools(mountedTools)
        : mountedTools.filter(t => !t.defaultHidden);
    }

    const totalCount = ctx.engine.getRegisteredToolCount?.() ?? 0;
    const lines = showAll
      ? [`All registered tools (${tools.length}):`]
      : [`Available tools (${tools.length}/${totalCount}):`];
    for (const tool of tools) {
      lines.push(`  ${tool.name}`);
      lines.push(`    ${tool.description}`);
    }
    ctx.logger.info(lines.join('\n'));
    return true;
  },
};

// ── /systemprompt ─────────────────────────────────────────────────────

const systemPromptCommand: DroneSlashCommand = {
  command: '/systemprompt',
  description: 'Show the current system prompt',
  // Read-only, instant — safe to run while the LLM is working.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    const headerMessages = (await ctx.engine.buildSystemMessages?.()) ?? [];
    const footerMessages = (await ctx.engine.buildFooterMessages?.()) ?? [];
    const lines: string[] = ['Header System Messages:'];
    for (const msg of headerMessages) {
      lines.push('────────────────────────────────────────');
      lines.push(msg.content);
    }
    lines.push('');
    lines.push('Footer Messages:');
    for (const msg of footerMessages) {
      lines.push('────────────────────────────────────────');
      lines.push(msg.content);
    }
    ctx.logger.info(lines.join('\n'));
    return true;
  },
};

// ── /tool ─────────────────────────────────────────────────────────────

function tryParseJson(raw: string): Record<string, unknown> | undefined {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      !Array.isArray(parsed)
    ) {
      return parsed as Record<string, unknown>;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

const toolCommand: DroneSlashCommand = {
  command: '/tool',
  description:
    'Tool utilities: /tool mount <name>, /tool unmount <name>|--all, or run a tool directly: /tool <name> [<json-args>]',
  subcommands: ['mount', 'unmount'],
  handler: async (ctx: DroneSlashCommandContext) => {
    const sub = ctx.args[0];

    // ── /tool mount <canonicalName> ──
    if (sub === 'mount') {
      const name = ctx.args[1];
      if (!name || ctx.args.length > 2) {
        ctx.logger.error(
          'Usage: /tool mount <canonicalName>  e.g. /tool mount file__read'
        );
        return true;
      }
      if (!ctx.engine.mountTool) {
        ctx.logger.error('/tool mount: no mountTool callback available');
        return true;
      }
      const alreadyMounted =
        ctx.engine.listMountedTools?.().some(t => t.name === name) ?? false;
      if (alreadyMounted) {
        ctx.logger.info(`Already mounted ${name}.`);
        return true;
      }
      const def = ctx.engine.mountTool(name);
      if (!def) {
        ctx.logger.error(`Unknown tool: ${name}`);
      } else {
        ctx.logger.info(`Mounted ${name}.`);
      }
      return true;
    }

    // ── /tool unmount <canonicalName> | --all ──
    if (sub === 'unmount') {
      if (!ctx.engine.unmountTool || !ctx.engine.listMountedTools) {
        ctx.logger.error('/tool unmount: no unmount callback available');
        return true;
      }
      if (ctx.args[1] === '--all') {
        const targets = ctx.engine
          .listMountedTools()
          .filter(t => !t.name.startsWith('runtime__'));
        if (targets.length === 0) {
          ctx.logger.info('No mounted tools to unmount.');
          return true;
        }
        const unmounted: string[] = [];
        const skipped: string[] = [];
        for (const t of targets) {
          const outcome = ctx.engine.unmountTool(t.name);
          if (outcome.unmounted) {
            unmounted.push(t.name);
          } else {
            skipped.push(t.name);
          }
        }
        if (unmounted.length > 0) {
          ctx.logger.info(
            `Unmounted ${unmounted.length} tool(s): ${unmounted.join(', ')}`
          );
        }
        if (skipped.length > 0) {
          ctx.logger.warn(
            `Skipped ${skipped.length} protected tool(s): ${skipped.join(', ')}`
          );
        }
        return true;
      }
      const name = ctx.args[1];
      if (!name || ctx.args.length > 2) {
        ctx.logger.error(
          'Usage: /tool unmount <canonicalName>  or  /tool unmount --all'
        );
        return true;
      }
      const outcome = ctx.engine.unmountTool(name);
      if (!outcome.unmounted) {
        ctx.logger.error(`Cannot unmount ${name}: ${outcome.reason}`);
      } else {
        ctx.logger.info(`Unmounted ${name}.`);
      }
      return true;
    }

    const rest = ctx.line.slice('/tool '.length).trim();
    const firstSpace = rest.indexOf(' ');
    const toolName = firstSpace === -1 ? rest : rest.slice(0, firstSpace);
    const rawJson = firstSpace === -1 ? '{}' : rest.slice(firstSpace + 1);
    const parsed = tryParseJson(rawJson);
    if (parsed === undefined) {
      ctx.logger.error(`Invalid JSON: ${rawJson}`);
      return true;
    }
    try {
      await ctx.engine.runHooks('onBeforePrompt');
      const result = await ctx.engine.executeTool(toolName, parsed);
      ctx.logger.info(toToolResultContent(result));
      await ctx.engine.runHooks('onAfterToolCall', {
        calls: [{ name: toolName, arguments: parsed }],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.logger.error(`Error: ${msg}`);
    }
    return true;
  },
};

// ── /exec ─────────────────────────────────────────────────────────────

const execCommand: DroneSlashCommand = {
  command: '/exec',
  description: 'Run a shell command: /exec <command>',
  handler: async (ctx: DroneSlashCommandContext) => {
    const command = ctx.line.slice('/exec '.length).trim();
    if (!command) {
      ctx.logger.error('Usage: /exec <command>');
      return true;
    }
    try {
      await ctx.engine.runHooks('onBeforePrompt');
      const result = await ctx.engine.executeTool('exec__run', {
        command,
        cwd: process.cwd(),
      });
      ctx.logger.info(toToolResultContent(result));
      await ctx.engine.runHooks('onAfterToolCall', {
        calls: [
          { name: 'exec__run', arguments: { command, cwd: process.cwd() } },
        ],
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      ctx.logger.error(`Error: ${msg}`);
    }
    return true;
  },
};

// ── /debug ─────────────────────────────────────────────────────────────

const debugCommand: DroneSlashCommand = {
  command: '/debug',
  description:
    'Enable or disable a debug subsystem: /debug enable|disable <name>',
  subcommands: ['enable', 'disable'],
  handler: async (ctx: DroneSlashCommandContext) => {
    if (!ctx.conversation) {
      ctx.logger.warn(
        'Conversation service not available — cannot manage debug subsystems.'
      );
      return true;
    }

    const args = ctx.args;

    // No arguments: show current state + usage
    if (args.length === 0) {
      const subsystems = ctx.conversation.getDebugSubsystems();
      const state =
        subsystems.length > 0
          ? `Debug subsystems: ${subsystems.join(', ')}`
          : 'No debug subsystems enabled.';
      ctx.logger.info(
        `${state}\nUsage: /debug enable|disable <subsystem>\nExample: /debug enable llm`
      );
      return true;
    }

    // Wrong number of arguments
    if (args.length !== 2) {
      ctx.logger.info(
        'Usage: /debug enable|disable <subsystem>\nExample: /debug enable llm'
      );
      return true;
    }

    const [action, subsystem] = args;

    if (action === 'enable') {
      ctx.conversation.enableDebugSubsystem(subsystem);
      ctx.logger.info(`Debug subsystem "${subsystem}" enabled.`);
    } else if (action === 'disable') {
      ctx.conversation.disableDebugSubsystem(subsystem);
      ctx.logger.info(`Debug subsystem "${subsystem}" disabled.`);
    } else {
      ctx.logger.warn(`Invalid action "${action}". Use "enable" or "disable".`);
    }

    return true;
  },
};

// ── /steer ────────────────────────────────────────────────────────────

const steerCommand: DroneSlashCommand = {
  command: '/steer',
  description:
    'Inject a message into the current turn (or send normally when idle)',
  // Must run mid-round — queuing would defer it to a later round and defeat
  // the purpose.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    const message = ctx.line.slice('/steer '.length).trim();
    if (!message) {
      ctx.logger.error('Usage: /steer <message>');
      return true;
    }
    if (!ctx.conversation?.steerMessage) {
      ctx.logger.error('/steer: not available in this host');
      return true;
    }
    await ctx.conversation.steerMessage(message);
    return true;
  },
};

// ── /btw ──────────────────────────────────────────────────────────────

const btwCommand: DroneSlashCommand = {
  command: '/btw',
  description:
    'Ask a side question about the current context (ephemeral; not added to history)',
  // The side-query is independent of the main loop and runs concurrently.
  busyBehavior: true,
  handler: async (ctx: DroneSlashCommandContext) => {
    const question = ctx.line.slice('/btw '.length).trim();
    if (!question) {
      ctx.logger.error('Usage: /btw <question>');
      return true;
    }
    if (!ctx.conversation?.askAside) {
      ctx.logger.error('/btw: not available in this host');
      return true;
    }
    await ctx.conversation.askAside(question);
    return true;
  },
};

// ── All built-in commands ─────────────────────────────────────────────

export const BUILT_IN_SLASH_COMMANDS: DroneSlashCommand[] = [
  exitCommand,
  quitCommand,
  helpCommand,
  clearCommand,
  pluginsCommand,
  toolsCommand,
  systemPromptCommand,
  toolCommand,
  execCommand,
  debugCommand,
  steerCommand,
  btwCommand,
];

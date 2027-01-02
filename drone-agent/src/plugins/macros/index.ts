import os from 'node:os';
import path from 'node:path';
import type {
  DroneMacroDefinition,
  DroneMacroProvider,
  DroneMacrosCapability,
  DronePlugin,
  DroneSlashCommandContext,
} from 'drone-core';
import {
  PRECEDENCE_PROJECT,
  PRECEDENCE_USER,
  RESERVED_MACRO_COMMANDS,
  insertSortedByPrecedence,
  removeById,
  substituteMacroArgs,
} from 'drone-core';
import { createDiskMacroProvider } from './provider.js';

export const macrosPlugin: DronePlugin = {
  metadata: {
    id: 'macros',
    name: 'Macros',
    version: '1.0.0',
    description: 'Custom slash commands from .macro files',
    defaultEnabled: true,
  },
  register: async registration => {
    const { logger, registerSlashCommand, unregisterSlashCommand, offer } =
      registration;
    const projectDir = process.cwd();

    const providers: DroneMacroProvider[] = [];
    const registeredCommands = new Set<string>();

    function getAllMacros(): DroneMacroDefinition[] {
      const seen = new Set<string>();
      const result: DroneMacroDefinition[] = [];
      for (const provider of providers) {
        for (const macro of provider.getMacros()) {
          if (seen.has(macro.command)) continue;
          seen.add(macro.command);
          result.push(macro);
        }
      }
      return result;
    }

    function formatMacroUsage(macro: DroneMacroDefinition): string {
      let usage = `/${macro.command}`;
      for (const spec of macro.argSpec) {
        usage += spec.required
          ? ` <$${spec.position}>`
          : ` [$${spec.position}?]`;
      }
      if (macro.hasCatchAll) {
        usage += macro.catchAllOptional ? ' [$$...]' : ' <$$...>';
      }
      return usage;
    }

    function formatMacroHelp(macro: DroneMacroDefinition): string {
      const usage = formatMacroUsage(macro);
      return `  ${usage.padEnd(40)}${macro.description}`;
    }

    function makeHandler(macro: DroneMacroDefinition) {
      return async (ctx: DroneSlashCommandContext): Promise<boolean> => {
        const { args, logger: ctxLogger } = ctx;
        try {
          registration.emitEvent({
            kind: 'macroExecuted',
            command: macro.command,
          });
          for (const step of macro.steps) {
            if (step.kind === 'slashCommand') {
              const substituted = substituteMacroArgs(step.line, args, macro);
              if (ctx.engine.dispatchSlashCommand) {
                const handled = await ctx.engine.dispatchSlashCommand(
                  substituted,
                  ctx
                );
                if (!handled) {
                  ctxLogger.warn(`Macro step not handled: ${substituted}`);
                }
              } else {
                ctxLogger.warn(
                  'Macro engine does not support dispatchSlashCommand'
                );
              }
            } else {
              const substituted = substituteMacroArgs(step.text, args, macro);
              ctxLogger.info(substituted);
              if (ctx.conversation?.sendUserMessage) {
                await ctx.engine.runHooks?.('onBeforePrompt');
                await ctx.conversation.sendUserMessage(
                  substituted,
                  undefined,
                  undefined,
                  { skipCommandHint: true }
                );
                await ctx.engine.runHooks?.('onAfterToolCall');
              } else {
                ctx.sessionManager?.appendUserMessage(substituted);
              }
            }
          }
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          const usage = formatMacroUsage(macro);
          ctxLogger.warn(
            `Macro "${macro.command}" error: ${message}\nUsage: ${usage}`
          );
        }
        return true;
      };
    }

    function syncSlashCommands(): void {
      for (const command of [...registeredCommands]) {
        unregisterSlashCommand?.(command);
      }
      registeredCommands.clear();

      const taken = new Set(
        (registration.listSlashCommands?.() ?? []).map(cmd => cmd.command)
      );

      for (const macro of getAllMacros()) {
        if (RESERVED_MACRO_COMMANDS.includes(macro.command)) {
          logger.warn(
            `Macro "${macro.command}" skipped: it shadows a built-in command.`
          );
          continue;
        }
        if (registeredCommands.has(macro.command)) continue;
        if (taken.has(macro.command)) {
          logger.warn(
            `Macro "${macro.command}" skipped: the command is already in use.`
          );
          continue;
        }
        registerSlashCommand({
          command: macro.command,
          description: macro.description,
          handler: makeHandler(macro),
        });
        registeredCommands.add(macro.command);
      }
    }

    async function reloadMacros(): Promise<void> {
      for (const provider of providers) {
        await provider.reloadMacros();
      }
      syncSlashCommands();
    }

    // Internal disk providers. Order does not matter; the registry sorts.
    insertSortedByPrecedence(
      providers,
      createDiskMacroProvider({
        id: 'macro-provider-project',
        precedence: PRECEDENCE_PROJECT,
        source: 'project',
        dir: path.join(projectDir, '.drone-agent', 'macros'),
        logger,
      })
    );
    insertSortedByPrecedence(
      providers,
      createDiskMacroProvider({
        id: 'macro-provider-user',
        precedence: PRECEDENCE_USER,
        source: 'user',
        dir: path.join(os.homedir(), '.drone-agent', 'macros'),
        logger,
      })
    );

    await reloadMacros();

    const capability: DroneMacrosCapability = {
      getMacros: () => getAllMacros(),
      getMacro: command => getAllMacros().find(m => m.command === command),
      reloadMacros,
      registerProvider: provider => {
        insertSortedByPrecedence(providers, provider);
        syncSlashCommands();
      },
      unregisterProvider: providerId => {
        removeById(providers, providerId);
        syncSlashCommands();
      },
    };
    offer<DroneMacrosCapability>(capability);

    registration.hooks.onPluginsLoaded(async () => {
      await reloadMacros();
      logger.info(`loaded ${getAllMacros().length} macro(s)`);
    });

    registration.registerHelp('/macro list           List available macros');
    registration.registerHelp('/macro show <name>    Show a macro definition');
    registration.registerHelp(
      '/macro reload         Reload .macro files from disk'
    );
    registration.registerHelp(
      '/macro providers      List macro providers and their macro counts'
    );

    registerSlashCommand({
      command: '/macro',
      description: 'Manage macros: list, show, reload, providers.',
      subcommands: ['list', 'reload', 'show', 'providers'],
      busyBehavior: true,
      handler: async ctx => {
        const subcommand = ctx.args[0] ?? '';
        if (subcommand === 'list') {
          const all = getAllMacros();
          ctx.logger.info(
            all.length === 0
              ? 'No macros loaded.'
              : `Loaded macros:\n${all.map(m => formatMacroHelp(m)).join('\n')}`
          );
          return true;
        }
        if (subcommand === 'reload') {
          await reloadMacros();
          ctx.logger.info(`Reloaded ${getAllMacros().length} macro(s).`);
          return true;
        }
        if (subcommand === 'show') {
          const name = ctx.args.slice(1).join(' ');
          if (!name) {
            ctx.logger.warn('Usage: /macro show <name>');
            return true;
          }
          const macro = capability.getMacro(
            name.startsWith('/') ? name : `/${name}`
          );
          if (!macro) {
            ctx.logger.warn(`Unknown macro: ${name}`);
            return true;
          }
          ctx.logger.info(
            `Macro: ${macro.command}\nDescription: ${macro.description}\nSource: ${macro.source}\nSteps: ${macro.steps.length}`
          );
          return true;
        }
        if (subcommand === 'providers') {
          ctx.logger.info(
            providers
              .map(
                p =>
                  `${p.id} (precedence ${p.precedence}): ${p.getMacros().length}`
              )
              .join('\n')
          );
          return true;
        }
        ctx.logger.warn(
          'Unknown macro command. Try: /macro list, /macro show <name>, /macro reload, /macro providers'
        );
        return true;
      },
    });

    registration.registerHelp(
      `\n  Macros:\n${getAllMacros()
        .map(m => formatMacroHelp(m))
        .join('\n')}`
    );

    registration.registerWorkflow({
      name: 'reload',
      description: 'Reload all .macro files from disk',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      run: async () => {
        await reloadMacros();
        return {
          toolResult: JSON.stringify({
            reloaded: true,
            count: getAllMacros().length,
          }),
        };
      },
    });
  },
};

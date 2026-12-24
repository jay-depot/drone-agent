import {
  DRONE_PORTABLE_CONTEXT_CAPABILITY_ID,
  type DronePlugin,
  type DroneSlashCommandContext,
} from 'drone-core';
import { registerPortableContextContributor } from '../shared/portable-context-contributor.js';

type FocusState = {
  currentFocus: string | null;
};

export const focusPlugin: DronePlugin = {
  metadata: {
    id: 'focus',
    name: 'Focus',
    version: '0.1.0',
    description:
      'Maintains a session focus that is included in the system prompt.',
    defaultEnabled: false,
    dependencies: [
      { id: DRONE_PORTABLE_CONTEXT_CAPABILITY_ID, optional: true },
    ],
  },
  register: async registration => {
    const state: FocusState = {
      currentFocus: null,
    };

    registerPortableContextContributor(registration, {
      id: 'focus',
      export: () => ({ currentFocus: state.currentFocus }),
      import: data => {
        const restored = data as { currentFocus?: string | null };
        state.currentFocus = restored.currentFocus ?? null;
      },
    });

    registration.registerPromptFragment({
      key: 'focus-current',
      phase: 'header',
      render: async () => {
        if (!state.currentFocus) {
          return '';
        }
        return `# Current Focus

**Primary Objective:** ${state.currentFocus}

If you have no other direct instructions from the user, pursue this focus until it is completed.`;
      },
    });

    // Slash command: /focus
    registration.registerSlashCommand({
      command: '/focus',
      description: 'Session focus management: set, clear, show',
      subcommands: ['show', 'set', 'clear'],
      // Read-only `show` runs immediately while the LLM works; `set`/`clear`
      // mutate shared focus state mid-turn, so they queue unless --now is
      // passed (the universal escape hatch).
      busyBehavior: (invocation: { subcommand: string | undefined }) =>
        invocation.subcommand === 'show' ||
        invocation.subcommand === undefined ||
        invocation.subcommand === '',
      handler: async (ctx: DroneSlashCommandContext) => {
        const subcommand = ctx.args[0] ?? '';

        // /focus show (default if no subcommand)
        if (subcommand === 'show' || subcommand === '') {
          if (state.currentFocus) {
            ctx.logger.info(`Current focus: ${state.currentFocus}`);
          } else {
            ctx.logger.info('No focus set. Use /focus set <thing> to set one.');
          }
          return true;
        }

        // /focus set
        if (subcommand === 'set') {
          const focus = ctx.args.slice(1).join(' ').trim();

          if (!focus) {
            ctx.logger.info(
              'Usage: /focus set <Current thing to focus on>\nExample: /focus set Fix login bug'
            );
            return true;
          }

          state.currentFocus = focus;
          ctx.logger.info(`Focus set to: ${state.currentFocus}`);
          registration.emitEvent({ kind: 'focusChanged', focus });
          return true;
        }

        // /focus clear
        if (subcommand === 'clear') {
          state.currentFocus = null;
          ctx.logger.info('Focus cleared.');
          registration.emitEvent({ kind: 'focusChanged', focus: null });
          return true;
        }

        // Unknown subcommand - show help
        ctx.logger.info(
          `Usage: /focus <subcommand> [args]
  Subcommands:
    show           Show current focus
    set <focus>    Set the focus
    clear          Clear the focus`
        );
        return true;
      },
    });

    // Help text
    registration.registerHelp('/focus show        Show current focus');
    registration.registerHelp('/focus set <focus> Set the focus');
    registration.registerHelp('/focus clear       Clear the focus');

    registration.hooks.onPluginsLoaded(async () => {
      registration.logger.info('focus plugin ready');
    });

    // Mid-panel widget
    registration.offer({
      id: 'focus',
      label: 'FOCUS',
      getContent: () => {
        if (!state.currentFocus) return [];
        return ['SET'];
      },
    });
  },
};

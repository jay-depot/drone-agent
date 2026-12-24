import {
  insertSortedByPrecedence,
  removeById,
  insertWriterSorted,
  toToolResultContent,
  DRONE_PORTABLE_CONTEXT_CAPABILITY_ID,
} from 'drone-core';
import { registerPortableContextContributor } from '../../shared/portable-context-contributor.js';
import { PersonaListBlock } from '../../tui/components/PersonaListBlock.js';
import { PersonaSelectBlock } from '../../tui/components/PersonaSelectBlock.js';
import { PersonaCreateBlock } from '../../tui/components/PersonaCreateBlock.js';
import type {
  DronePersonaCapability,
  DronePersonaDefinition,
  DronePersonaProvider,
  DronePersonaWriter,
  DronePlugin,
  DronePromptFragment,
  DroneSkillDefinition,
  DroneToolDescriptor,
} from 'drone-core';
import { filterByGlobPatterns } from 'drone-core';
import { personaCreateWorkflow } from './wizard.js';
import { getRejectedPersonas } from './loader.js';

// Re-export capability type from drone-core for backward compatibility.
export type { DronePersonaCapability } from 'drone-core';

export const personaPlugin: DronePlugin = {
  metadata: {
    id: 'persona',
    name: 'Persona',
    version: '0.1.0',
    description:
      'Broker for persona providers. Manages active persona, selection, and persona management tools.',
    defaultEnabled: false,
    dependencies: [
      { id: DRONE_PORTABLE_CONTEXT_CAPABILITY_ID, optional: true },
    ],
  },
  register: async registration => {
    const config = registration.getConfig();

    const providers: DronePersonaProvider[] = [];
    const writers: DronePersonaWriter[] = [];
    let activePersona: DronePersonaDefinition | null = null;
    let lastNotifiedId: string | null = null;
    const changeCallbacks: Array<
      (persona: DronePersonaDefinition | null) => void
    > = [];

    // ── Merge helpers ─────────────────────────────────────────────────────
    function getAllPersonas(): DronePersonaDefinition[] {
      const seen = new Set<string>();
      const result: DronePersonaDefinition[] = [];
      // Iterate in precedence order (ascending). For duplicate ids,
      // the first (highest-priority) provider wins.
      for (const provider of providers) {
        for (const persona of provider.getPersonas()) {
          if (!seen.has(persona.id)) {
            seen.add(persona.id);
            result.push(persona);
          }
        }
      }
      return result;
    }

    function getPersonaById(id: string): DronePersonaDefinition | undefined {
      for (const provider of providers) {
        const persona = provider.getPersona(id);
        if (persona) return persona;
      }
      return undefined;
    }

    function expandPremountedCanonical(): string[] {
      if (!activePersona?.premountedTools) return [];
      const result: string[] = [];
      for (const [pluginId, toolNames] of Object.entries(
        activePersona.premountedTools
      )) {
        for (const toolName of toolNames) {
          result.push(`${pluginId}__${toolName}`);
        }
      }
      return result;
    }

    function allowedToolsMatches(canonical: string): boolean {
      if (!activePersona?.allowedTools) return false;
      const matched = filterByGlobPatterns(
        [canonical],
        activePersona.allowedTools
      );
      return matched.length > 0;
    }

    function applyToolPremount(): void {
      // Unmount all currently-mounted non-runtime tools.
      for (const tool of registration.listMountedTools()) {
        if (tool.name.startsWith('runtime__')) continue;
        if (tool.preventUnmount) continue;
        registration.unmountTool(tool.name);
      }
      // Mount the active persona's premounted tools.
      const premount = activePersona?.premountedTools;
      if (!premount) return;
      for (const [pluginId, toolNames] of Object.entries(premount)) {
        for (const toolName of toolNames) {
          const canonical = `${pluginId}__${toolName}`;
          const def = registration.mountTool(canonical);
          if (!def) {
            registration.logger.warn(
              `premountedTools: unknown tool "${canonical}"`
            );
            continue;
          }
          if (def.defaultHidden && !allowedToolsMatches(canonical)) {
            registration.logger.warn(
              `premountedTools: "${canonical}" is defaultHidden and not in allowedTools; it will still be visible because premounted. Add it to allowedTools or remove the premount.`
            );
          }
        }
      }
    }

    function getFilteredTools(
      allTools: DroneToolDescriptor[]
    ): DroneToolDescriptor[] {
      const premountedNames = new Set(expandPremountedCanonical());
      const patterns = activePersona?.allowedTools;
      const names = allTools.map(t => t.name);
      const includedByAllowedTools = patterns
        ? new Set(filterByGlobPatterns(names, patterns))
        : undefined;
      // filterByGlobPatterns with only exclusion patterns returns every name
      // no `!` pattern excludes, so it yields the non-excluded set directly.
      const notExcluded = patterns
        ? new Set(
            filterByGlobPatterns(
              names,
              patterns.filter(p => p.startsWith('!'))
            )
          )
        : undefined;

      return allTools.filter(t => {
        if (premountedNames.has(t.name)) return true;
        if (t.alwaysVisible || t.defaultMounted) {
          return notExcluded?.has(t.name) ?? true;
        }
        if (!includedByAllowedTools) return !t.defaultHidden;
        return includedByAllowedTools.has(t.name);
      });
    }

    function getFilteredSkills(
      allSkills: DroneSkillDefinition[]
    ): DroneSkillDefinition[] {
      // Isolation first: a persona-owned skill is visible only to its owner.
      const visible = allSkills.filter(isSkillVisible);

      const active = activePersona;
      if (!active?.allowedSkills) {
        return visible;
      }

      // `allowedSkills` globs filter only the global skills; an owner's own
      // skills are always visible to it.
      const ownedSkills = visible.filter(s => s.personaId === active.id);
      const globalSkills = visible.filter(s => !s.personaId);
      const filteredIds = filterByGlobPatterns(
        globalSkills.map(s => s.id),
        active.allowedSkills
      );
      const filteredSet = new Set(filteredIds);
      return [
        ...globalSkills.filter(s => filteredSet.has(s.id)),
        ...ownedSkills,
      ];
    }

    function isSkillVisible(skill: DroneSkillDefinition): boolean {
      if (!skill.personaId) return true;
      return activePersona?.id === skill.personaId;
    }

    // Dynamic prompt fragment that renders the active persona's override/fragments
    const personaFragment: DronePromptFragment = {
      key: 'persona',
      phase: 'header',
      render: async () => {
        if (!activePersona) return false;
        const parts: string[] = [];
        if (activePersona.systemPromptOverride) {
          parts.push(`# [Persona brief: "${activePersona.name}"]`);
          parts.push(activePersona.systemPromptOverride);
        }
        if (
          activePersona.promptFragments &&
          activePersona.promptFragments.length > 0
        ) {
          parts.push('## Observe the following additional instructions:');
          activePersona.promptFragments.forEach(fragment => {
            parts.push(`- ${fragment}`);
          });
        }
        return parts.length > 0 ? parts.join('\n\n') : false;
      },
    };

    registration.registerPromptFragment(personaFragment);

    const availablePersonasFragment: DronePromptFragment = {
      key: 'personas-available',
      phase: 'header',
      render: async () => {
        const all = getAllPersonas();
        if (all.length === 0) return false;
        const parts: string[] = [];
        parts.push('# Available personas:');
        all.forEach(p => {
          parts.push(
            `- **${p.name} (${p.id})**${
              p.description ? `: ${p.description}` : ''
            }`
          );
        });
        return parts.join('\n');
      },
    };

    registration.registerPromptFragment(availablePersonasFragment);

    function notifyChange(): void {
      const from = lastNotifiedId;
      const to = activePersona?.id ?? null;
      lastNotifiedId = to;
      registration.emitEvent({
        kind: 'personaChanged',
        from,
        to,
      });
      applyToolPremount();
      for (const cb of changeCallbacks) {
        cb(activePersona);
      }
    }

    async function activatePersona(
      id: string | null
    ): Promise<DronePersonaDefinition | null> {
      if (id === null) {
        activePersona = null;
        notifyChange();
        return null;
      }

      const found = getPersonaById(id);
      if (!found) {
        return null;
      }

      activePersona = found;
      notifyChange();
      return found;
    }

    // Capability offered to TUI and other plugins
    const capability: DronePersonaCapability = {
      getActivePersona: () => activePersona,
      getPersonas: () => getAllPersonas(),
      selectPersona: (id: string | null) => {
        void activatePersona(id).then(activated => {
          if (id !== null && !activated) {
            registration.logger.warn(`persona "${id}" not found`);
          }
        });
      },
      onPersonaChange: callback => {
        changeCallbacks.push(callback);
      },
      reloadPersonas: async () => {
        const previous = activePersona;
        for (const provider of providers) {
          await provider.reloadPersonas();
        }
        // Re-activate the previously active persona (if any) so the
        // activePersona reference still resolves to a current object.
        if (previous) {
          const stillExists = getPersonaById(previous.id);
          if (stillExists) {
            activePersona = stillExists;
          } else {
            activePersona = null;
          }
          notifyChange();
        }
        registration.logger.info(
          `reloaded personas from ${providers.length} provider(s)`
        );
      },
      registerProvider: (provider: DronePersonaProvider) => {
        insertSortedByPrecedence(providers, provider);
        registration.logger.info(
          `persona provider "${provider.id}" registered (precedence: ${provider.precedence})`
        );
      },
      unregisterProvider: (providerId: string) => {
        removeById(providers, providerId);
        registration.logger.info(
          `persona provider "${providerId}" unregistered`
        );
      },
      registerWriter: (writer: DronePersonaWriter) => {
        insertWriterSorted(writers, writer);
        registration.logger.info(
          `persona writer "${writer.id}" registered (scope: ${writer.scope})`
        );
      },
      unregisterWriter: (writerId: string) => {
        removeById(writers, writerId);
        registration.logger.info(`persona writer "${writerId}" unregistered`);
      },
      getWriters: () => [...writers],
      getFilteredTools: (allTools: DroneToolDescriptor[]) =>
        getFilteredTools(allTools),
      getFilteredSkills: (allSkills: DroneSkillDefinition[]) =>
        getFilteredSkills(allSkills),
      isSkillVisible: (skill: DroneSkillDefinition) => isSkillVisible(skill),
    };

    registration.offer(capability);

    // Portable-context contributor: restore the active persona by id. Scope is
    // not stored on the definition, so restore resolves by provider precedence
    // (ADR 246). Activation re-premounts the persona's tools and emits
    // personaChanged; this runs BEFORE portable-context's additive remount, so
    // the additive pass only adds back tools the persona does not own.
    registerPortableContextContributor(registration, {
      id: 'persona',
      export: () => ({ personaId: activePersona?.id ?? null }),
      import: async data => {
        const restored = data as { personaId?: string | null };
        const personaId = restored.personaId ?? null;
        if (personaId === null) {
          activePersona = null;
          notifyChange();
          return;
        }
        await activatePersona(personaId);
      },
    });

    // -----------------------------------------------------------------------
    // onPluginsLoaded — load personas (activation moved to onSessionStart)
    // -----------------------------------------------------------------------
    registration.hooks.onPluginsLoaded(async () => {
      await capability.reloadPersonas();

      const all = getAllPersonas();
      if (all.length === 0) {
        registration.logger.info(
          'no persona files found (looked in ~/.drone-agent/personas/<name>/persona.md and .drone-agent/personas/<name>/persona.md)'
        );
        return;
      }

      registration.logger.info(
        `loaded ${all.length} persona(s): ${all.map(p => p.id).join(', ')}`
      );
    });

    // -----------------------------------------------------------------------
    // onSessionStart — activate configured/runtime persona
    // -----------------------------------------------------------------------
    registration.hooks.onSessionStart(async () => {
      // Resolution order: the explicit --persona flag (fatal if it will not
      // resolve), then the DRONE_PERSONA env fallback, then config.activePersona
      // (both lenient). Only the flag is validated; a stale env var or config
      // default must not abort startup.
      const runtime = registration.request<{ persona?: string }>('runtime');
      const explicit = runtime?.persona;
      const envPersona = process.env.DRONE_PERSONA;
      const candidate = explicit ?? envPersona ?? config.activePersona;
      if (!candidate) return;

      const activated = await activatePersona(candidate);
      if (activated) {
        registration.logger.info(
          `active persona: ${activated.name} (${activated.id})`
        );
        return;
      }

      const swarmEnabled = registration
        .listPlugins()
        .some(p => p.id === 'swarm' && p.enabled);

      const rejected = getRejectedPersonas().find(r => r.id === candidate);
      if (explicit && rejected) {
        throw new Error(
          `persona "${candidate}" could not be loaded: ${rejected.reason}`
        );
      }

      const message = swarmEnabled
        ? `persona "${candidate}" not found. Swarm personas are loaded, but ` +
          `none has id "${candidate}" — check the id and its scope ` +
          `(local/beacon/coordinator).`
        : `persona "${candidate}" not found. This agent is running WITHOUT ` +
          `swarm connectivity — if "${candidate}" is a swarm persona, enable ` +
          `the "swarm" plugin for this agent (see ~/.drone-agent/config.json).`;

      if (explicit) {
        throw new Error(message);
      }
      registration.logger.warn(message);
    });

    // -----------------------------------------------------------------------
    // persona.list
    // -----------------------------------------------------------------------
    registration.registerTool({
      name: 'list',
      description:
        'List all available personas with their descriptions. ' +
        'Pass showCurrent=true to include the currently active persona in the response.',
      inputSchema: {
        type: 'object',
        properties: {
          showCurrent: {
            type: 'boolean',
            description:
              'If true, include the currently active persona in the response.',
          },
        },
        additionalProperties: false,
      },
      execute: async input => {
        const all = getAllPersonas();
        const response: Record<string, unknown> = {
          activePersona: activePersona?.id ?? null,
          personas: all.map(p => ({
            id: p.id,
            name: p.name,
            description: p.description,
            hasOverride: !!p.systemPromptOverride,
            fragmentCount: p.promptFragments?.length ?? 0,
            uiColor: p.uiColor ?? null,
            toolCallLimit: p.toolCallLimit ?? null,
          })),
        };

        if (input.showCurrent === true) {
          if (activePersona) {
            response.currentPersona = {
              id: activePersona.id,
              name: activePersona.name,
              description: activePersona.description,
              hasOverride: !!activePersona.systemPromptOverride,
              fragmentCount: activePersona.promptFragments?.length ?? 0,
              uiColor: activePersona.uiColor ?? null,
              toolCallLimit: activePersona.toolCallLimit ?? null,
            };
          } else {
            response.currentPersona = null;
          }
        }

        return JSON.stringify(response, null, 2);
      },
      renderComponent: state => PersonaListBlock({ state }),
    });

    // -----------------------------------------------------------------------
    // persona.select
    // -----------------------------------------------------------------------
    registration.registerTool({
      name: 'select',
      description:
        'Switch the active persona by id. Use "none" to clear the active persona.',
      inputSchema: {
        type: 'object',
        properties: {
          id: {
            type: 'string',
            description:
              'Persona id to activate, or "none" to clear. Must be a loaded persona.',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      execute: async input => {
        const rawId =
          typeof input.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (rawId === 'none' || rawId === '') {
          activePersona = null;
          notifyChange();
          return JSON.stringify(
            { activePersona: null, message: 'Persona cleared.' },
            null,
            2
          );
        }

        const found = getPersonaById(rawId);
        if (!found) {
          const all = getAllPersonas();
          return JSON.stringify(
            {
              error: true,
              message: `Unknown persona "${rawId}". Available personas: ${all.map(p => p.id).join(', ') || '(none)'}.`,
            },
            null,
            2
          );
        }

        activePersona = found;
        notifyChange();
        return JSON.stringify(
          {
            activePersona: found.id,
            name: found.name,
            uiColor: found.uiColor ?? null,
            message: `Switched to persona "${found.name}".`,
          },
          null,
          2
        );
      },
      renderComponent: state => PersonaSelectBlock({ state }),
    });

    // -----------------------------------------------------------------------
    // persona.create — delegates to the persona-create workflow so all
    // three entry points (tool call / slash command / --workflow CLI
    // flag) share one implementation.
    // -----------------------------------------------------------------------
    registration.registerTool({
      name: 'create',
      description:
        'Interactively create a new persona .md file. Asks for scope, id, and description; has the LLM write the persona; validates and installs it.',
      inputSchema: personaCreateWorkflow.inputSchema ?? {
        type: 'object',
        additionalProperties: false,
      },
      execute: async input => {
        const result = await registration.runWorkflow('persona__create', input);
        return (
          result.toolResult ??
          JSON.stringify({ ok: true, message: 'Workflow completed.' }, null, 2)
        );
      },
      renderComponent: state => PersonaCreateBlock({ state }),
    });

    // -----------------------------------------------------------------------
    // persona.create workflow — same shape as the tool, but takes a
    // workflow context (with elicit, projectDir, config, requestCapability).
    // -----------------------------------------------------------------------
    registration.registerWorkflow(personaCreateWorkflow);

    // Help snippets surface in `/help` and the TUI help screen.
    registration.registerHelp('/persona list         List available personas');
    registration.registerHelp(
      '/persona create       Interactive wizard to author a new persona'
    );
    registration.registerHelp(
      '/persona select <id>  Switch active persona (or "none" to clear)'
    );
    registration.registerHelp('/persona current      Show current persona');

    // -----------------------------------------------------------------------
    // /persona slash command — handles all subcommands (list, current,
    // select, create) via the engine's slash command dispatch. Both
    // the CLI interactive loop and the TUI delegate to this handler
    // instead of hardcoding persona-specific logic.
    // -----------------------------------------------------------------------
    registration.registerSlashCommand({
      command: '/persona',
      description: 'Manage personas: list, create, select, current.',
      subcommands: ['list', 'current', 'select', 'create'],
      // Read-only subcommands (list, current) run immediately while the LLM
      // works; select/create mutate session state -> queue unless --now.
      busyBehavior: (invocation: { subcommand: string | undefined }) =>
        invocation.subcommand === 'list' || invocation.subcommand === 'current',
      handler: async ctx => {
        const subcommand = ctx.args[0] ?? '';

        if (subcommand === 'list') {
          ctx.logger.info(
            toToolResultContent(
              await ctx.engine.executeTool('persona__list', {})
            )
          );
          return true;
        }

        if (subcommand === 'current') {
          ctx.logger.info(
            toToolResultContent(
              await ctx.engine.executeTool('persona__list', {
                showCurrent: true,
              })
            )
          );
          return true;
        }

        if (subcommand === 'select') {
          const id = ctx.args.slice(1).join(' ');
          if (!id) {
            ctx.logger.warn('Usage: /persona select <id> (or "none" to clear)');
            return true;
          }
          ctx.logger.info(
            toToolResultContent(
              await ctx.engine.executeTool('persona__select', { id })
            )
          );
          return true;
        }

        if (subcommand === 'create') {
          // Workflows that elicit the user need an interactive host.
          // In a non-interactive run (no host attached) runWorkflow
          // itself throws a clear error.
          if (!ctx.engine.runWorkflow) {
            ctx.logger.warn('Workflow API not available in this build.');
            return true;
          }
          await ctx.engine.runHooks('onBeforePrompt');
          const result = await ctx.engine.runWorkflow('persona__create', {});
          if (result.toolResult) {
            ctx.logger.info(result.toolResult);
          }
          await ctx.engine.runHooks('onAfterToolCall');
          if (result.kickMessage && ctx.conversation && ctx.sessionManager) {
            // Re-enter the chat loop so the assistant can summarise.
            await ctx.engine.runHooks('onBeforePrompt');
            const reply = await ctx.conversation.sendUserMessage(
              result.kickMessage
            );
            if (reply.length > 0) {
              ctx.logger.info(reply);
            }
            await ctx.engine.runHooks('onAfterToolCall');
          }
          return true;
        }

        ctx.logger.warn(
          'Unknown persona command. Try: /persona list, /persona create, /persona select <id>, /persona current'
        );
        return true;
      },
    });
  },
};

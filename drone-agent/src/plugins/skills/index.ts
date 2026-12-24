import { randomUUID } from 'node:crypto';
import {
  DRONE_REFERENCE_CAPABILITY_ID,
  insertSortedByPrecedence,
  removeById,
  insertWriterSorted,
  skillStorageKey,
  toToolResultContent,
} from 'drone-core';
import { SkillsRecallBlock } from '../../tui/components/SkillsRecallBlock.js';
import { appendSyntheticToolExchange } from '../../shared/synthetic-tool-exchange.js';
import { resolveToolResultBudget } from '../../runtime/cap-tool-result.js';
import { SkillsListBlock } from '../../tui/components/SkillsListBlock.js';
import { SkillsCreateBlock } from '../../tui/components/SkillsCreateBlock.js';
import type {
  DronePlugin,
  DronePromptFragment,
  DroneRecallEnhancer,
  DroneSkillDefinition,
  DroneSkillProvider,
  DroneSkillWriter,
  DroneOwnedSkillWriter,
  DroneSkillsCapability,
  DroneReferenceCapability,
} from 'drone-core';
import { skillsCreateWorkflow } from './wizard.js';

// Re-export capability types from drone-core for backward compatibility.
export type { DroneSkillsCapability, DroneRecallEnhancer } from 'drone-core';

export const skillsPlugin: DronePlugin = {
  metadata: {
    id: 'skills',
    name: 'Skills',
    version: '0.1.0',
    description:
      'Broker for skill providers. Provides skills.recall, skills.list, skills.reload, skills.create tools.',
    defaultEnabled: false,
    dependencies: [
      { id: 'persona', optional: true },
      { id: DRONE_REFERENCE_CAPABILITY_ID, optional: true },
    ],
  },
  register: async registration => {
    const providers: DroneSkillProvider[] = [];
    const writers: DroneSkillWriter[] = [];
    const ownedWriters: DroneOwnedSkillWriter[] = [];
    const recallEnhancers: DroneRecallEnhancer[] = [];

    function getAllSkills(): DroneSkillDefinition[] {
      const seen = new Set<string>();
      const result: DroneSkillDefinition[] = [];
      for (const provider of providers) {
        for (const skill of provider.getSkills()) {
          // Dedupe on the composite identity so a global skill and one or
          // more persona-owned copies of the same id all survive.
          const identity = skillStorageKey(skill.personaId, skill.id);
          if (seen.has(identity)) continue;
          seen.add(identity);
          result.push(skill);
        }
      }
      return result;
    }

    function getSkillById(id: string): DroneSkillDefinition | undefined {
      for (const provider of providers) {
        const skill = provider.getSkill(id);
        if (skill) return skill;
      }
      return undefined;
    }

    type PersonaSkillGate = {
      isSkillVisible: (skill: DroneSkillDefinition) => boolean;
      getActivePersona: () => { id: string } | null;
    };

    function getPersonaGate(): PersonaSkillGate | undefined {
      return registration.request<PersonaSkillGate>('persona');
    }

    /**
     * Global skills plus the active persona's own skills. This is the
     * LLM-facing view — persona-owned skills are isolated to their owner.
     */
    function getVisibleSkills(): DroneSkillDefinition[] {
      const gate = getPersonaGate();
      return getAllSkills().filter(s =>
        gate ? gate.isSkillVisible(s) : !s.personaId
      );
    }

    /**
     * Resolve a skill by public id from the visible set. When several skills
     * share an id (a global and one or more owned copies) the active persona's
     * own skill wins; otherwise the global; otherwise the first match.
     */
    function resolveVisibleSkill(id: string): DroneSkillDefinition | undefined {
      const lower = id.trim().toLowerCase();
      const gate = getPersonaGate();
      const visible = getAllSkills().filter(s =>
        gate ? gate.isSkillVisible(s) : !s.personaId
      );
      const candidates = visible.filter(s => s.id.toLowerCase() === lower);
      if (candidates.length === 0) return undefined;
      const activeId = gate?.getActivePersona()?.id;
      return (
        candidates.find(s => s.personaId && s.personaId === activeId) ??
        candidates.find(s => !s.personaId) ??
        candidates[0]
      );
    }

    function findSkill(id: string): DroneSkillDefinition | undefined {
      return resolveVisibleSkill(id);
    }

    /** Unfiltered lookup — the operator escape hatch (ignores isolation). */
    function findAnySkill(id: string): DroneSkillDefinition | undefined {
      const lower = id.trim().toLowerCase();
      return (
        getSkillById(lower) ??
        getAllSkills().find(s => s.id.toLowerCase() === lower)
      );
    }

    async function applyEnhancers(
      skill: DroneSkillDefinition
    ): Promise<string> {
      let body = skill.body;
      for (const enhancer of recallEnhancers) {
        body = await enhancer(skill.id, body);
      }
      return body;
    }

    /**
     * Render a skill body with recall enhancers applied — the same path
     * `skills__recall` uses. Returns undefined when the id is unknown.
     */
    async function renderSkillBody(id: string): Promise<string | undefined> {
      const skill = findSkill(id);
      if (!skill) return undefined;
      return applyEnhancers(skill);
    }

    const skillsFragment: DronePromptFragment = {
      key: 'skills',
      phase: 'header',
      render: async () => {
        const all = getAllSkills();
        if (all.length === 0) return false;

        const personaCap = registration.request<{
          getFilteredSkills: (
            skills: DroneSkillDefinition[]
          ) => DroneSkillDefinition[];
        }>('persona');
        const visible = personaCap
          ? personaCap.getFilteredSkills(all)
          : all.filter(s => !s.personaId);

        if (visible.length === 0) return false;

        const lines: string[] = ['# Skills'];

        for (const skill of visible) {
          lines.push(`## ${skill.id}`);
          lines.push(`- id: ${skill.id}`);
          lines.push(`- description: ${skill.description}`);
          lines.push('- recall when:');
          for (const condition of skill.recall ?? []) {
            lines.push(`  - ${condition}`);
          }
        }

        if (lines.length === 1) {
          // Only "# Skills" — no skills to show
          return false;
        }

        lines.push(
          'Call `skills.recall` with `{"id": "..."}` to load full instructions.'
        );
        return lines.join('\n');
      },
    };

    registration.registerPromptFragment(skillsFragment);

    const capability: DroneSkillsCapability = {
      getSkills: () => getAllSkills(),
      getSkill: (id: string) => getSkillById(id),
      renderSkillBody,
      reloadSkills: async () => {
        for (const provider of providers) {
          await provider.reloadSkills();
        }
        registration.logger.info(
          `reloaded skills from ${providers.length} provider(s)`
        );
      },
      registerProvider: (provider: DroneSkillProvider) => {
        insertSortedByPrecedence(providers, provider);
        registration.logger.info(
          `skill provider "${provider.id}" registered (precedence: ${provider.precedence})`
        );
      },
      unregisterProvider: (providerId: string) => {
        removeById(providers, providerId);
        registration.logger.info(`skill provider "${providerId}" unregistered`);
      },
      registerWriter: (writer: DroneSkillWriter) => {
        insertWriterSorted(writers, writer);
        registration.logger.info(
          `skill writer "${writer.id}" registered (scope: ${writer.scope})`
        );
      },
      unregisterWriter: (writerId: string) => {
        removeById(writers, writerId);
        registration.logger.info(`skill writer "${writerId}" unregistered`);
      },
      getWriters: () => [...writers],
      registerOwnedWriter: (writer: DroneOwnedSkillWriter) => {
        insertWriterSorted(ownedWriters, writer);
        registration.logger.info(
          `owned skill writer "${writer.id}" registered (scope: ${writer.scope})`
        );
      },
      unregisterOwnedWriter: (writerId: string) => {
        removeById(ownedWriters, writerId);
        registration.logger.info(
          `owned skill writer "${writerId}" unregistered`
        );
      },
      getOwnedWriters: () => [...ownedWriters],
      onRecall: (enhancer: DroneRecallEnhancer) => {
        recallEnhancers.push(enhancer);
      },
    };
    registration.offer(capability);

    const reference = registration.request<DroneReferenceCapability>(
      DRONE_REFERENCE_CAPABILITY_ID
    );
    reference?.registerKind('skill', async value => {
      const id = value.trim().toLowerCase();
      const body = await renderSkillBody(id);
      return body === undefined
        ? {
            block: '',
            images: [],
            notice: `[unknown skill: ${id}]`,
            dedupKey: `skill:${id}`,
          }
        : { block: body, images: [], dedupKey: `skill:${id}` };
    });

    registration.hooks.onPluginsLoaded(async () => {
      await capability.reloadSkills();
      const all = getAllSkills();
      if (all.length > 0) {
        registration.logger.info(
          `loaded ${all.length} skill(s): ${all.map(s => s.id).join(', ')}`
        );
      }
    });

    registration.registerTool({
      name: 'recall',
      description:
        'Load a skill body by id. Use when a task matches its recall conditions.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Skill id.' },
          all: {
            type: 'boolean',
            description:
              'Administrative view — include skills owned by other personas.',
          },
        },
        required: ['id'],
        additionalProperties: false,
      },
      execute: async input => {
        const id =
          typeof input.id === 'string' ? input.id.trim().toLowerCase() : '';
        if (!id) {
          throw new Error('skills.recall requires a non-empty id string.');
        }

        const skill =
          input.all === true ? findAnySkill(id) : resolveVisibleSkill(id);
        if (!skill) {
          const all = getAllSkills();
          throw new Error(
            `Unknown skill "${id}". Available skills: ${all.map(s => s.id).join(', ')}`
          );
        }

        const body =
          input.all === true
            ? await applyEnhancers(skill)
            : ((await renderSkillBody(id)) ?? skill.body);

        return JSON.stringify(
          {
            id: skill.id,
            name: skill.name,
            description: skill.description,
            source: skill.source,
            body,
          },
          null,
          2
        );
      },
      renderComponent: state => SkillsRecallBlock({ state }),
    });

    registration.registerTool({
      name: 'list',
      description:
        'List all available skills with their descriptions and recall conditions. ' +
        'Pass reload=true to reload skill files from disk first.',
      inputSchema: {
        type: 'object',
        properties: {
          reload: {
            type: 'boolean',
            description:
              'If true, reload skills from disk first before listing.',
          },
          includeRemark: {
            type: 'boolean',
            description: 'Include author remarks in the result.',
          },
          all: {
            type: 'boolean',
            description:
              'Administrative view — include skills owned by other personas.',
          },
        },
        additionalProperties: false,
      },
      execute: async input => {
        if (input.reload === true) {
          await capability.reloadSkills();
        }
        const skills = input.all === true ? getAllSkills() : getVisibleSkills();
        return JSON.stringify(
          {
            count: skills.length,
            skills: skills.map(s => ({
              id: s.id,
              name: s.name,
              description: s.description,
              recall: s.recall,
              source: s.source,
              hasBody: s.body.length > 0,
              ...(s.personaId ? { personaId: s.personaId } : {}),
              ...(input.includeRemark === true && s.remark
                ? { remark: s.remark }
                : {}),
            })),
          },
          null,
          2
        );
      },
      renderComponent: state => SkillsListBlock({ state }),
    });

    registration.registerTool({
      name: 'create',
      description:
        'Interactively create a new skill .md file. Asks for scope, id, description, and recall conditions; writes a skeleton file and asks the coding agent to fill in the body.',
      inputSchema: skillsCreateWorkflow.inputSchema ?? {
        type: 'object',
        additionalProperties: false,
      },
      execute: async input => {
        const result = await registration.runWorkflow('skills__create', input);
        return (
          result.toolResult ??
          JSON.stringify({ ok: true, message: 'Workflow completed.' }, null, 2)
        );
      },
      renderComponent: state => SkillsCreateBlock({ state }),
    });

    registration.registerWorkflow(skillsCreateWorkflow);

    registration.registerHelp('/skills list         List available skills');
    registration.registerHelp(
      '/skills create       Interactive wizard to author a new skill'
    );
    registration.registerHelp(
      '/skills recall <id>  Load full instructions for a skill'
    );
    registration.registerHelp(
      '/skills reload       Reload skill files from disk'
    );

    registration.registerSlashCommand({
      command: '/skills',
      description: 'Manage skills: list, create, recall, reload.',
      subcommands: ['list', 'recall', 'reload', 'create'],
      // Read-only subcommands (list, recall, reload) run immediately while
      // the LLM works; `create` launches an interactive wizard that mutates
      // session state, so it queues unless --now is passed.
      busyBehavior: (invocation: { subcommand: string | undefined }) =>
        invocation.subcommand !== 'create',
      handler: async ctx => {
        const subcommand = ctx.args[0] ?? '';

        if (subcommand === 'list') {
          ctx.logger.info(
            toToolResultContent(
              await ctx.engine.executeTool('skills__list', {
                all: true,
                includeRemark: true,
              })
            )
          );
          return true;
        }

        if (subcommand === 'recall') {
          const id = ctx.args.slice(1).join(' ');
          if (!id) {
            ctx.logger.warn('Usage: /skills recall <id>');
            return true;
          }

          // Execute the tool to get skill data
          const result = await ctx.engine.executeTool('skills__recall', {
            id,
            all: true,
          });
          const raw = toToolResultContent(result);
          const skill = JSON.parse(raw);

          // Append to conversation context as a synthetic, correctly-paired
          // tool-call/result so the OpenAI-family wire format stays valid.
          if (ctx.sessionManager) {
            appendSyntheticToolExchange(ctx.sessionManager, {
              toolName: 'skills__recall',
              toolCallId: `skills-recall-${randomUUID()}`,
              arguments: { id },
              content: raw,
              maxTokens: resolveToolResultBudget(
                ctx.engine.getConfig?.()?.session ?? {
                  contextWindowTokens: 32768,
                }
              ),
            });
          }

          // Tell the user it worked (not the full body)
          const skillDef = getSkillById(id.trim().toLowerCase());
          ctx.logger.info(
            `Loaded skill: ${skill.name} (${skill.source})${skillDef?.remark ? ` — ${skillDef.remark}` : ''}`
          );
          return true;
        }

        if (subcommand === 'reload') {
          ctx.logger.info(
            toToolResultContent(
              await ctx.engine.executeTool('skills__list', {
                all: true,
                reload: true,
                includeRemark: true,
              })
            )
          );
          return true;
        }

        if (subcommand === 'create') {
          if (!ctx.engine.runWorkflow) {
            ctx.logger.warn('Workflow API not available in this build.');
            return true;
          }
          await ctx.engine.runHooks('onBeforePrompt');
          const result = await ctx.engine.runWorkflow('skills__create', {});
          if (result.toolResult) {
            ctx.logger.info(result.toolResult);
          }
          await ctx.engine.runHooks('onAfterToolCall');
          if (result.kickMessage && ctx.conversation && ctx.sessionManager) {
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
          'Unknown skills command. Try: /skills list, /skills create, /skills recall <id>, /skills reload'
        );
        return true;
      },
    });
  },
};

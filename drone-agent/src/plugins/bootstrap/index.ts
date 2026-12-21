import type { DronePlugin } from 'drone-core';
import { loadBootstrapContent } from './loader.js';

/**
 * The subset of the config capability this plugin needs. The config plugin
 * offers `setValue`, but the canonical `DroneConfigCapability` in drone-core
 * does not declare it, so a structural type names it precisely here.
 */
type ConfigPersistCapability = {
  setValue: (
    scope: 'project' | 'user',
    key: string,
    value: unknown
  ) => Promise<void>;
};

export const bootstrapPlugin: DronePlugin = {
  metadata: {
    id: 'bootstrap',
    name: 'Bootstrap',
    version: '0.3.0',
    description:
      'Knowledge base and setup playbooks for the drone software. Use with --plugin bootstrap to enable.',
    defaultEnabled: false,
    dependencies: [{ id: 'config', optional: true }],
  },
  register: async registration => {
    const content = await loadBootstrapContent(registration.logger);

    registration.registerTool({
      name: 'list',
      description:
        'List the bootstrap knowledge base and playbooks. Optionally filter by kind.',
      inputSchema: {
        type: 'object',
        properties: {
          kind: {
            type: 'string',
            enum: ['reference', 'playbook', 'template'],
          },
        },
        additionalProperties: false,
      },
      execute: async input => {
        const kind = typeof input.kind === 'string' ? input.kind : undefined;
        const items = content.items
          .filter(item => (kind ? item.kind === kind : true))
          .map(item => ({
            id: item.id,
            kind: item.kind,
            title: item.title,
            description: item.description,
          }));
        return JSON.stringify({ count: items.length, items }, null, 2);
      },
    });

    registration.registerTool({
      name: 'read',
      description:
        'Read one bootstrap knowledge base item or playbook by id. Use bootstrap__list to find ids.',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string' },
        },
        required: ['id'],
        additionalProperties: false,
      },
      execute: async input => {
        const id = typeof input.id === 'string' ? input.id.trim() : '';
        if (id.length === 0) {
          throw new Error('bootstrap.read requires a non-empty id string.');
        }
        const item = content.items.find(i => i.id === id);
        if (!item) {
          throw new Error(
            `Unknown bootstrap item "${id}". Available: ${content.available().join(', ')}`
          );
        }
        const body = await content.read(id);
        return JSON.stringify(
          {
            id: item.id,
            kind: item.kind,
            title: item.title,
            description: item.description,
            body,
          },
          null,
          2
        );
      },
    });

    registration.registerTool({
      name: 'enable_plugin',
      description:
        'Enable one or more plugins in the running session. Resolves every ' +
        'required dependency in one call. Optionally writes enabledPlugins.<id> ' +
        'to a config file so the choice survives a restart. Moves no tools: the ' +
        "new plugin's tools are registered but not mounted; mount the ones you " +
        'need with runtime__mount_tool.',
      inputSchema: {
        type: 'object',
        properties: {
          ids: {
            type: 'array',
            items: { type: 'string' },
            description: 'Plugin ids to enable.',
          },
          persist: {
            type: 'boolean',
            description:
              'When true, write enabledPlugins.<id> for every enabled ' +
              'plugin to a config file.',
          },
          scope: {
            type: 'string',
            enum: ['project', 'user'],
            description: 'Config scope to write to. Defaults to "project".',
          },
        },
        required: ['ids'],
        additionalProperties: false,
      },
      execute: async input => {
        const ids = (Array.isArray(input.ids) ? input.ids : [])
          .map(id => (typeof id === 'string' ? id.trim() : ''))
          .filter(id => id.length > 0);
        if (ids.length === 0) {
          throw new Error('bootstrap.enable_plugin requires at least one id.');
        }
        const persist = input.persist === true;
        const scope = input.scope === 'user' ? 'user' : 'project';

        const statuses = registration.listPlugins();
        const known = new Set(statuses.map(s => s.id));
        const unknown = ids.filter(id => !known.has(id));
        if (unknown.length > 0) {
          throw new Error(
            `Unknown plugin id(s): ${unknown.join(', ')}. ` +
              `Available: ${statuses
                .map(s => s.id)
                .sort()
                .join(', ')}`
          );
        }

        const closure = registration.resolvePluginEnableClosure(ids);
        const enabledNow: string[] = [];
        const alreadyEnabled: string[] = [];
        for (const id of closure) {
          const wasEnabled = statuses.find(s => s.id === id)?.enabled === true;
          const ok = await registration.enablePlugin(id);
          if (!ok) continue;
          (wasEnabled ? alreadyEnabled : enabledNow).push(id);
        }

        const persisted: string[] = [];
        let persistError: string | undefined;
        if (persist) {
          const configCap =
            registration.request<ConfigPersistCapability>('config');
          if (!configCap) {
            persistError =
              'The config plugin is not enabled, so persist is unavailable.';
          } else {
            for (const id of closure) {
              await configCap.setValue(scope, `enabledPlugins.${id}`, true);
              persisted.push(id);
            }
          }
        }

        return JSON.stringify(
          {
            enabledNow,
            alreadyEnabled,
            unknown,
            persisted,
            persistError,
            reminder:
              enabledNow.length > 0
                ? 'Tools from these plugins are registered but NOT mounted. ' +
                  'Call runtime__list_tools with the plugin id, then ' +
                  'runtime__mount_tool for each tool you need.'
                : undefined,
          },
          null,
          2
        );
      },
    });

    registration.registerPromptFragment({
      key: 'bootstrap',
      phase: 'header',
      render: async () => {
        const listed = content.items.filter(item => item.kind !== 'template');
        if (listed.length === 0) return false;
        return [
          '# Bootstrap',
          '',
          'Setup help and reference:',
          ...listed.map(item => `- ${item.id} — ${item.description}`),
          '',
          'Call `bootstrap__read` with `{"id": "..."}` to load one item.',
        ].join('\n');
      },
    });
  },
};

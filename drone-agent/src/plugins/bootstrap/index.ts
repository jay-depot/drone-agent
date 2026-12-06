import type { DronePlugin } from 'drone-core';
import { loadBootstrapContent } from './loader.js';

export const bootstrapPlugin: DronePlugin = {
  metadata: {
    id: 'bootstrap',
    name: 'Bootstrap',
    version: '0.3.0',
    description:
      'Knowledge base and setup playbooks for the drone software. Use with --plugin bootstrap to enable.',
    defaultEnabled: false,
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

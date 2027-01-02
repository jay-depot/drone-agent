import type { DroneCronCapability, DronePlugin } from 'drone-core';
import { MARKER_PREFIX, createCrontabManager } from './crontab.js';

export const cronPlugin: DronePlugin = {
  metadata: {
    id: 'cron',
    name: 'Cron',
    version: '0.1.0',
    description: 'Manage crontab entries. Marker-keyed and idempotent.',
    defaultEnabled: false,
  },
  register: async registration => {
    const cron = createCrontabManager();
    registration.offer<DroneCronCapability>(cron);

    registration.registerTool({
      name: 'list',
      description: 'List the drone-agent crontab entries.',
      inputSchema: {
        type: 'object',
        properties: {},
        additionalProperties: false,
      },
      execute: async () => {
        const lines = await cron.readCrontab();
        const entries: Array<{ marker: string; line: string }> = [];
        for (let i = 0; i < lines.length; i += 1) {
          const line = lines[i];
          if (line.startsWith(MARKER_PREFIX)) {
            entries.push({
              marker: line.slice(MARKER_PREFIX.length),
              line: lines[i + 1] ?? '',
            });
          }
        }
        return JSON.stringify({ count: entries.length, entries }, null, 2);
      },
    });

    registration.registerTool({
      name: 'ensure',
      description:
        'Add or replace a marker-keyed crontab entry. A second call with the same marker replaces the existing line instead of adding a duplicate.',
      inputSchema: {
        type: 'object',
        properties: {
          marker: { type: 'string' },
          line: { type: 'string' },
        },
        required: ['marker', 'line'],
        additionalProperties: false,
      },
      execute: async input => {
        const marker =
          typeof input.marker === 'string' ? input.marker.trim() : '';
        const line = typeof input.line === 'string' ? input.line.trim() : '';
        if (marker.length === 0 || line.length === 0) {
          throw new Error('cron.ensure requires marker and line.');
        }
        await cron.ensureEntry({ marker, line });
        return JSON.stringify({ ok: true, marker, line }, null, 2);
      },
    });

    registration.registerTool({
      name: 'remove',
      description: 'Remove a marker-keyed crontab entry and its marker line.',
      inputSchema: {
        type: 'object',
        properties: {
          marker: { type: 'string' },
        },
        required: ['marker'],
        additionalProperties: false,
      },
      execute: async input => {
        const marker =
          typeof input.marker === 'string' ? input.marker.trim() : '';
        if (marker.length === 0) {
          throw new Error('cron.remove requires a marker.');
        }
        await cron.removeEntry(marker);
        return JSON.stringify({ ok: true, marker }, null, 2);
      },
    });
  },
};

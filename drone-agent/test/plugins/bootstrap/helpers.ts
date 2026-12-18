/**
 * Shared helpers for the bootstrap content gates.
 *
 * The two gates disagree about what a tool token means. `playbook-tools.test.ts`
 * asks whether the tool is reachable in a session the playbook describes.
 * `content-truth.test.ts` asks whether a retired command has come back. Both
 * need to read `--plugin <id>` out of prose, so that parse lives here once.
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { builtInPlugins } from '../../../src/plugins/index.js';

export const CONTENT_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../src/plugins/bootstrap/content'
);

export const TOOL_TOKEN = /\b([a-z][a-z0-9-]*)__([a-z][a-z0-9_]*)\b/g;

/**
 * The plugin that hosts the content is always reachable while a reader is
 * reading it, because reading it required the plugin to be on.
 */
const HOST_PLUGIN = 'bootstrap';

export type ManifestItem = {
  id: string;
  kind: string;
  title: string;
  description: string;
  file: string;
};

const pluginById = new Map(
  builtInPlugins.map(plugin => [plugin.metadata.id, plugin])
);

/** True when a plain session already has this plugin on. */
export function isAlwaysAvailable(pluginId: string): boolean {
  if (pluginId === HOST_PLUGIN) return true;
  const plugin = pluginById.get(pluginId);
  return Boolean(plugin?.metadata.defaultEnabled || plugin?.metadata.required);
}

/**
 * Every `--plugin <id>` name the text tells the reader to add. Accepts the
 * `--plugin a,b` and `--plugin a --plugin b` forms.
 */
export function namedPlugins(body: string): Set<string> {
  const names = new Set<string>();
  for (const match of body.matchAll(/--plugin[=\s]+(\S+)/g)) {
    for (const name of match[1].split(',')) {
      const trimmed = name.replace(/[^-a-z0-9]/g, '');
      if (trimmed.length > 0) names.add(trimmed);
    }
  }
  return names;
}

export function namesPlugin(body: string, pluginId: string): boolean {
  return namedPlugins(body).has(pluginId);
}

/**
 * Split a markdown body into the smallest regions that hold one command.
 *
 * A whole-page scan cannot see a single broken command: one page that names a
 * plugin correctly anywhere would excuse a command that omits it elsewhere.
 * Fenced code blocks are their own region; prose is split at each list item and
 * each blank line, so a numbered step or a bullet is one region.
 */
export function commandBlocks(body: string): string[] {
  const blocks: string[] = [];
  for (const match of body.matchAll(/```[a-zA-Z]*\n([\s\S]*?)```/g)) {
    blocks.push(match[1]);
  }

  const prose = body.replace(/```[a-zA-Z]*\n[\s\S]*?```/g, '\n\n');
  let current: string[] = [];
  const flush = (): void => {
    if (current.length > 0) {
      blocks.push(current.join('\n'));
      current = [];
    }
  };

  for (const line of prose.split('\n')) {
    if (line.trim().length === 0) {
      flush();
      continue;
    }
    if (/^\s*(?:[-*]|\d+\.)\s+/.test(line)) flush();
    current.push(line);
  }
  flush();
  return blocks;
}

export async function readManifest(): Promise<ManifestItem[]> {
  const raw = await readFile(path.join(CONTENT_DIR, 'manifest.json'), 'utf-8');
  const parsed = JSON.parse(raw) as { items?: ManifestItem[] };
  return Array.isArray(parsed.items) ? parsed.items : [];
}

export async function contentFileBody(file: string): Promise<string> {
  return readFile(path.join(CONTENT_DIR, file), 'utf-8');
}

export async function itemsByKind(
  kind: string
): Promise<Array<{ id: string; body: string }>> {
  const items = await readManifest();
  return Promise.all(
    items
      .filter(item => item.kind === kind)
      .map(async item => ({
        id: item.id,
        body: await contentFileBody(item.file),
      }))
  );
}

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export type DroneBootstrapItemKind = 'reference' | 'playbook' | 'template';

export type DroneBootstrapItem = {
  id: string;
  kind: DroneBootstrapItemKind;
  title: string;
  description: string;
  file: string;
};

export type DroneBootstrapLogger = {
  warn: (message: string) => void;
  info: (message: string) => void;
};

export type DroneBootstrapContent = {
  contentDir: string;
  items: DroneBootstrapItem[];
  available: () => string[];
  read: (id: string) => Promise<string>;
};

export function resolveContentDir(): string {
  const fromEnv = process.env['BOOTSTRAP_CONTENT_PATH'];
  if (fromEnv && fromEnv.trim().length > 0) {
    return path.resolve(fromEnv.trim());
  }
  const here = path.dirname(fileURLToPath(import.meta.url));
  return path.join(here, 'content');
}

function unknownItemMessage(id: string, ids: string[]): string {
  return `Unknown bootstrap item "${id}". Available: ${ids.join(', ')}`;
}

export async function loadBootstrapContent(
  logger: DroneBootstrapLogger
): Promise<DroneBootstrapContent> {
  const contentDir = resolveContentDir();
  let items: DroneBootstrapItem[];
  try {
    const raw = await readFile(path.join(contentDir, 'manifest.json'), 'utf-8');
    const parsed = JSON.parse(raw) as { items?: DroneBootstrapItem[] };
    items = Array.isArray(parsed.items) ? parsed.items : [];
  } catch {
    logger.warn(
      `Bootstrap content was not found at ${contentDir}. The plugin serves no items. ` +
        'Set BOOTSTRAP_CONTENT_PATH to a content directory, or run a build that copies the content.'
    );
    return {
      contentDir,
      items: [],
      available: () => [],
      read: async (id: string) => {
        throw new Error(
          `Unknown bootstrap item ${id}. The bootstrap content was not found.`
        );
      },
    };
  }

  const byId = new Map(items.map(item => [item.id, item]));
  return {
    contentDir,
    items,
    available: () => items.map(item => item.id),
    read: async (id: string) => {
      const item = byId.get(id);
      if (!item) {
        throw new Error(
          unknownItemMessage(
            id,
            items.map(i => i.id)
          )
        );
      }
      return readFile(path.join(contentDir, item.file), 'utf-8');
    },
  };
}

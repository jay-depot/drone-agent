import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import type {
  DroneLogger,
  DroneMacroDefinition,
  DroneMacroProvider,
} from 'drone-core';
import { parseMacroFile } from 'drone-core';

export type DiskMacroProviderOptions = {
  id: string;
  precedence: number;
  source: 'user' | 'project';
  dir: string;
  logger?: DroneLogger;
};

/**
 * Build a macro provider that reads `*.macro` files from a directory.
 * Invalid files are skipped with a warning. A missing directory yields an
 * empty set.
 */
export function createDiskMacroProvider(
  options: DiskMacroProviderOptions
): DroneMacroProvider {
  const { id, precedence, source, dir, logger } = options;
  let macros = new Map<string, DroneMacroDefinition>();

  async function reloadMacros(): Promise<void> {
    let entries: string[];
    try {
      entries = await readdir(dir);
    } catch {
      macros = new Map();
      return;
    }
    const next = new Map<string, DroneMacroDefinition>();
    for (const entry of entries) {
      if (!entry.endsWith('.macro')) continue;
      const filePath = path.join(dir, entry);
      try {
        const content = await readFile(filePath, 'utf-8');
        const definition = parseMacroFile(content, filePath);
        definition.source = source;
        definition.precedence = precedence;
        next.set(definition.command, definition);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        logger?.warn(`Skipping invalid macro file "${filePath}": ${message}`);
      }
    }
    macros = next;
  }

  return {
    id,
    precedence,
    getMacros: () => [...macros.values()],
    getMacro: command => macros.get(command),
    reloadMacros,
  };
}

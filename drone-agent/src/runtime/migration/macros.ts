/**
 * Migration Service — local macro file helpers.
 *
 * A macro id comes from the file body, not the file name. The loader keys by
 * the command and ignores the file name. So the migration code must parse each
 * file to find its command.
 */

import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { macroId, parseMacroFile } from 'drone-core';
import { getMacroDir } from './paths.js';
import type { LocalScope } from './types.js';

const MACRO_EXTENSION = '.macro';

export type LocalMacro = {
  /** Command name without the leading slash. */
  id: string;
  description: string;
  /** Raw .macro file text. */
  body: string;
  filePath: string;
  /** File name, for a name/command mismatch warning. */
  fileName: string;
};

/** Read every valid `*.macro` file in a local scope. Dedupe by command, first wins. */
export async function scanLocalMacros(
  scope: LocalScope
): Promise<LocalMacro[]> {
  const dir = getMacroDir(scope);
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const seen = new Set<string>();
  const macros: LocalMacro[] = [];
  for (const entry of entries) {
    if (!entry.endsWith(MACRO_EXTENSION)) continue;
    const filePath = path.join(dir, entry);
    const body = await readFile(filePath, 'utf-8');
    let command: string;
    let description: string;
    try {
      const parsed = parseMacroFile(body, filePath);
      command = parsed.command;
      description = parsed.description;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.warn(`Skipping invalid macro file "${filePath}": ${message}`);
      continue;
    }
    const id = macroId(command);
    if (id !== entry.slice(0, -MACRO_EXTENSION.length)) {
      console.warn(
        `Macro file "${entry}" declares command "/${id}"; the id comes from the command.`
      );
    }
    if (seen.has(id)) continue;
    seen.add(id);
    macros.push({ id, description, body, filePath, fileName: entry });
  }
  return macros;
}

/** Find one local macro by its command id. */
export async function findLocalMacro(
  scope: LocalScope,
  id: string
): Promise<LocalMacro | undefined> {
  const macros = await scanLocalMacros(scope);
  return macros.find(m => m.id === id);
}

/** Warn when two files in one directory resolve to the same command. */
export async function warnOnMacroCollision(
  scope: LocalScope,
  id: string,
  writtenPath: string
): Promise<void> {
  const macros = await scanLocalMacros(scope);
  const others = macros.filter(m => m.id === id && m.filePath !== writtenPath);
  for (const other of others) {
    console.warn(
      `Macro "/${id}" already exists in ${other.fileName}; two files declare the same command.`
    );
  }
}

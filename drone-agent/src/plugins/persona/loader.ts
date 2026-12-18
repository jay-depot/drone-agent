import {
  readdir,
  readFile,
  access,
  constants as fsConstants,
} from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import type { DroneLogger, DronePersonaDefinition } from 'drone-core';
import { parsePersonaFrontmatter } from 'drone-common';

const PERSONA_DIR = 'personas';
const CONFIG_DIR = '.drone-agent';

/**
 * A persona file the loader refused because its frontmatter produced an
 * `error` diagnostic (an unclosed fence). Recorded so session start can tell
 * a refused persona apart from a genuinely missing one.
 */
export type RejectedPersona = {
  id: string;
  reason: string;
  scope?: 'user' | 'project';
};

const rejectedPersonas: RejectedPersona[] = [];

/** Ids of personas refused during the most recent load of each scope. */
export function getRejectedPersonas(): RejectedPersona[] {
  return [...rejectedPersonas];
}

/** Clear the refusal registry. Exposed for tests. */
export function clearRejectedPersonas(): void {
  rejectedPersonas.length = 0;
}

function removeRejectedForScope(scope: 'user' | 'project'): void {
  for (let i = rejectedPersonas.length - 1; i >= 0; i--) {
    if (rejectedPersonas[i].scope === scope) {
      rejectedPersonas.splice(i, 1);
    }
  }
}

/**
 * Map persona `.md` content to a `DronePersonaDefinition`.
 *
 * The frontmatter rule lives in `drone-common`'s `parsePersonaFrontmatter`
 * (the single implementation). This adapter maps the parser's `fields` to the
 * definition. A structurally broken file (an unclosed fence) yields a
 * definition with every structured field absent; the caller decides whether to
 * refuse it. This function never throws.
 *
 * The `tools` field filters which tools the LLM sees (glob patterns); the
 * `skills` field filters global skills; `premountedTools` maps plugin ids to
 * tool names automatically mounted when the persona is active.
 */
function _parsePersonaMdInternal(
  id: string,
  content: string,
  scope?: 'user' | 'project'
): DronePersonaDefinition {
  const { fields, body } = parsePersonaFrontmatter(content);

  const definition: DronePersonaDefinition = {
    id,
    name: fields.name ?? id,
    description: fields.description ?? `Persona: ${id}`,
    scope,
  };

  if (fields.uiColor !== undefined) {
    definition.uiColor = fields.uiColor;
  }
  if (fields.promptFragments !== undefined) {
    definition.promptFragments = fields.promptFragments;
  }
  if (fields.allowedSkills !== undefined) {
    definition.allowedSkills = fields.allowedSkills;
  }
  if (fields.allowedTools !== undefined) {
    definition.allowedTools = fields.allowedTools;
  }
  if (fields.premountedTools !== undefined) {
    definition.premountedTools = fields.premountedTools;
  }
  if (fields.toolCallLimit !== undefined) {
    definition.toolCallLimit = fields.toolCallLimit;
  }

  const systemPromptOverride = body.trim() || undefined;
  if (systemPromptOverride !== undefined) {
    definition.systemPromptOverride = systemPromptOverride;
  }

  return definition;
}

/**
 * Load all persona .md files from a given directory.
 *
 * Each persona lives in a subdirectory named after its id, with the persona
 * definition in a `persona.md` file inside that subdirectory. Subdirectories
 * without a `persona.md` file are silently skipped.
 *
 * A persona whose frontmatter produces an `error` diagnostic (an unclosed
 * fence) is refused: it is not returned, the logger warns, and its id is
 * recorded in the refusal registry. Warning-level defects (a duplicate key or
 * a non-positive `toolCallLimit`) do not refuse the persona.
 */
export async function loadPersonasFromDir(
  dir: string,
  scope: 'user' | 'project',
  logger?: DroneLogger
): Promise<DronePersonaDefinition[]> {
  removeRejectedForScope(scope);

  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const personas: DronePersonaDefinition[] = [];
  for (const entry of entries) {
    const personaDir = path.join(dir, entry);
    const personaFile = path.join(personaDir, 'persona.md');
    try {
      await access(personaFile, fsConstants.F_OK);
    } catch {
      // Not a persona subdirectory — skip
      continue;
    }
    const id = entry; // subdirectory name is the persona id
    const content = await readFile(personaFile, 'utf-8');
    const parsed = parsePersonaFrontmatter(content);
    if (!parsed.valid) {
      const reason = parsed.diagnostics[0]?.message ?? 'invalid frontmatter';
      logger?.warn(`persona "${id}" was refused: ${reason}`);
      rejectedPersonas.push({ id, reason, scope });
      continue;
    }
    personas.push(_parsePersonaMdInternal(id, content, scope));
  }
  return personas;
}

/**
 * Exported alias for `parsePersonaMd`. Used by the persona creation
 * wizard to validate the LLM's output before writing it to disk. The
 * function does not throw on missing frontmatter — it falls back to a
 * plain system-prompt-only persona.
 *
 * Note: the exported version does not accept a scope parameter since the
 * wizard validates before the file is written to a specific location. The
 * scope is assigned by `loadPersonasFromDir` when the file is loaded.
 */
export const parsePersonaMd = (
  id: string,
  content: string
): DronePersonaDefinition => _parsePersonaMdInternal(id, content);

/**
 * Load all personas from user and project directories.
 * Project-level personas override user-level personas with the same id.
 */
export async function loadPersonas(
  projectDir: string
): Promise<Map<string, DronePersonaDefinition>> {
  const userDir = path.join(os.homedir(), CONFIG_DIR, PERSONA_DIR);
  const projectPersonaDir = path.join(projectDir, CONFIG_DIR, PERSONA_DIR);

  const userPersonas = await loadPersonasFromDir(userDir, 'user');
  const projectPersonas = await loadPersonasFromDir(
    projectPersonaDir,
    'project'
  );

  const map = new Map<string, DronePersonaDefinition>();
  for (const p of userPersonas) {
    map.set(p.id, p);
  }
  // Project overrides
  for (const p of projectPersonas) {
    map.set(p.id, p);
  }

  return map;
}

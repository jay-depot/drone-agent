/**
 * Derive persona `name` / `description` metadata from the `.md` content stored
 * in a persona's `systemPrompt` column.
 *
 * The `.md` file (YAML frontmatter + body) is the source of truth for a
 * persona's metadata; the persona table's `name`/`description` columns are a
 * derived projection kept in sync at write time. The derivation uses the one
 * shared frontmatter parser (`drone-common`), the same parser the runtime
 * loader uses, so the persisted columns never diverge from what the agent sees.
 */

import { parsePersonaFrontmatter } from 'drone-common';

/**
 * Return `{ name, description }` derived from a persona's `.md` content.
 *
 * Uses `frontmatter.name` / `frontmatter.description` when present, else
 * falls back to the `id` and `Persona: ${id}` (matching the runtime loader).
 */
export function derivePersonaMetadata(
  systemPrompt: string,
  id: string
): { name: string; description: string } {
  const { fields } = parsePersonaFrontmatter(systemPrompt);
  return {
    name: fields.name ?? id,
    description: fields.description ?? `Persona: ${id}`,
  };
}

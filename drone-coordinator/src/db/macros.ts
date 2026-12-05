import {
  RESERVED_MACRO_COMMANDS,
  macroCommandName,
  type CreateMacroRequest,
  type Macro,
} from 'drone-core';
import { buildMacroRow, listRows } from 'drone-swarm-common';
import { getDatabase } from './init.js';
import { logger } from '../logger.js';

/**
 * A macro must not shadow a built-in slash command (ADR 284, D7).
 * Throws when `id` resolves to a reserved command name.
 */
function assertMacroIdAllowed(id: string): void {
  const command = macroCommandName(id);
  if (RESERVED_MACRO_COMMANDS.includes(command)) {
    throw new Error(
      `Macro id "${id}" is reserved: "${command}" is a built-in command.`
    );
  }
}

export function createMacro(req: CreateMacroRequest): Macro {
  assertMacroIdAllowed(req.id);
  const macro = buildMacroRow(req, { scope: 'coordinator' });

  const stmt = getDatabase().prepare(`
    INSERT INTO macros (id, description, body, scope, createdAt, updatedAt)
    VALUES (@id, @description, @body, @scope, @createdAt, @updatedAt)
  `);

  stmt.run(macro);
  logger.info(`Created macro: ${macro.id}`);
  return macro;
}

export function getMacro(id: string): Macro | undefined {
  const stmt = getDatabase().prepare('SELECT * FROM macros WHERE id = ?');
  return stmt.get(id) as Macro | undefined;
}

export function listMacros(): Macro[] {
  return listRows<Macro>(getDatabase, 'macros', { orderBy: 'id' });
}

/**
 * Update the body of a macro. The description is re-derived from the body, and
 * `createdAt` is preserved. The `id` is immutable and must still match the
 * command declared in the body.
 */
export function updateMacro(
  id: string,
  req: Partial<CreateMacroRequest>
): Macro | undefined {
  const existing = getMacro(id);
  if (!existing) return undefined;

  assertMacroIdAllowed(id);
  const macro = buildMacroRow(
    { id, body: req.body ?? existing.body },
    { scope: 'coordinator', existing }
  );

  const stmt = getDatabase().prepare(`
    UPDATE macros
    SET description = @description, body = @body, updatedAt = @updatedAt
    WHERE id = @id
  `);

  stmt.run(macro);
  logger.info(`Updated macro: ${macro.id}`);
  return macro;
}

export function deleteMacro(id: string): boolean {
  const stmt = getDatabase().prepare('DELETE FROM macros WHERE id = ?');
  const result = stmt.run(id) as { changes?: number } | undefined;
  const deleted = (result?.changes ?? 0) > 0;
  if (deleted) logger.info(`Deleted macro: ${id}`);
  return deleted;
}

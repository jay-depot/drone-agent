import { getDatabase } from './init.js';
import { logger } from '../logger.js';
import type { Macro, CreateMacroRequest } from '../types.js';
import { listRows, buildMacroRow } from 'drone-swarm-common';
import {
  parseMacroFile,
  macroCommandName,
  RESERVED_MACRO_COMMANDS,
} from 'drone-core';

/** Options for {@link createMacro}. Scope is server-derived, not client-trusted. */
export type CreateMacroOptions = { scope?: 'local' | 'coordinator' };

/** Parse a macro body and return its derived description. Throws on an invalid body. */
export function deriveMacroDescription(body: string): string {
  return parseMacroFile(body, '(request)').description;
}

/**
 * Reject a macro whose id would shadow a built-in slash command. The reserved
 * check is server-side so the rule has a single home (plan D7).
 */
function assertMacroIdAllowed(id: string): void {
  const command = macroCommandName(id);
  if (RESERVED_MACRO_COMMANDS.includes(command)) {
    throw new Error(
      `Macro id "${id}" is reserved: it would shadow the built-in command "${command}".`
    );
  }
}

export function createMacro(
  req: CreateMacroRequest,
  opts: CreateMacroOptions = {}
): Macro {
  assertMacroIdAllowed(req.id);
  const macro = buildMacroRow(req, { scope: opts.scope ?? 'local' });

  const stmt = getDatabase().prepare(`
    INSERT INTO macros (id, description, body, scope, createdAt, updatedAt)
    VALUES (@id, @description, @body, @scope, @createdAt, @updatedAt)
  `);
  stmt.run(macro);
  logger.info(`Created ${macro.scope} macro: ${macro.id}`);
  return macro;
}

export function getMacro(id: string): Macro | undefined {
  const stmt = getDatabase().prepare('SELECT * FROM macros WHERE id = ?');
  return stmt.get(id) as Macro | undefined;
}

export function listMacros(): Macro[] {
  return listRows<Macro>(getDatabase, 'macros', { orderBy: 'id' });
}

export function listLocalMacros(): Macro[] {
  return listRows<Macro>(getDatabase, 'macros', {
    filter: "WHERE scope = 'local'",
    orderBy: 'id',
  });
}

/**
 * Update the mutable fields of a macro. The id and scope are immutable; the
 * body is re-parsed and the description re-derived, and `createdAt` is kept.
 */
export function updateMacro(
  id: string,
  req: Partial<CreateMacroRequest>
): Macro | undefined {
  const existing = getMacro(id);
  if (!existing) return undefined;

  assertMacroIdAllowed(id);
  const updated = buildMacroRow(
    { id, body: req.body ?? existing.body },
    { scope: existing.scope, existing }
  );

  const stmt = getDatabase().prepare(`
    UPDATE macros
    SET description = @description, body = @body, updatedAt = @updatedAt
    WHERE id = @id
  `);
  stmt.run(updated);
  logger.info(`Updated macro: ${updated.id}`);
  return updated;
}

export function deleteMacro(id: string): boolean {
  const stmt = getDatabase().prepare('DELETE FROM macros WHERE id = ?');
  const result = stmt.run(id) as { changes?: number } | undefined;
  const deleted = (result?.changes ?? 0) > 0;
  if (deleted) logger.info(`Deleted macro: ${id}`);
  return deleted;
}

export function upsertMacroFromCoordinator(macro: Macro): void {
  const stmt = getDatabase().prepare(`
    INSERT OR REPLACE INTO macros (id, description, body, scope, createdAt, updatedAt)
    VALUES (@id, @description, @body, @scope, @createdAt, @updatedAt)
  `);
  stmt.run(macro);
  logger.info(`Synced coordinator macro: ${macro.id}`);
}

/**
 * Reconcile sweep for coordinator-scoped macros that vanished from the
 * coordinator. Callers must guard this with a successful, non-empty fetch so a
 * failed pull never wipes local data.
 */
export function deleteCoordinatorMacrosNotIn(ids: Set<string>): number {
  const list = Array.from(ids);
  const db = getDatabase();
  const stmt =
    list.length === 0
      ? db.prepare("DELETE FROM macros WHERE scope = 'coordinator'")
      : db.prepare(
          `DELETE FROM macros WHERE scope = 'coordinator' AND id NOT IN (${list.map(() => '?').join(', ')})`
        );
  const result = (list.length === 0 ? stmt.run() : stmt.run(...list)) as
    { changes?: number } | undefined;
  const removed = result?.changes ?? 0;
  if (removed > 0) {
    logger.info(
      `Reconcile: removed ${removed} stale coordinator-scoped macro(s)`
    );
  }
  return removed;
}

import { macroId, parseMacroFile } from 'drone-core';
import type { CreateMacroRequest, Macro } from 'drone-core';

export type BuildMacroRowOptions = {
  scope: 'local' | 'coordinator';
  /** Existing row, when updating. Preserves createdAt. */
  existing?: Pick<Macro, 'createdAt'>;
  now?: number;
};

/**
 * Validate a macro body and build a Macro row. Throws when the body is not a
 * valid macro or when `id` does not match the command declared in the body.
 */
export function buildMacroRow(
  req: CreateMacroRequest,
  options: BuildMacroRowOptions
): Macro {
  const parsed = parseMacroFile(req.body, '(request)');
  if (macroId(parsed.command) !== req.id) {
    throw new Error(
      `Macro id "${req.id}" does not match the command "${parsed.command}" in the body.`
    );
  }
  const now = options.now ?? Date.now();
  return {
    id: req.id,
    description: parsed.description,
    body: req.body,
    scope: options.scope,
    createdAt: options.existing?.createdAt ?? now,
    updatedAt: now,
  };
}

// ── Macro types (shared by agent, beacon, and coordinator) ──────────

/**
 * One step in a macro definition.
 * - `slashCommand`: a line starting with `/` that is dispatched as a slash command
 * - `chatPrompt`: any other non-empty, non-comment line sent as a chat message
 */
export type DroneMacroStep =
  { kind: 'slashCommand'; line: string } | { kind: 'chatPrompt'; text: string };

/**
 * A parsed macro definition loaded from a .macro file.
 */
export type DroneMacroDefinition = {
  /** Slash command name, with the leading slash. Example: "/deploy". */
  command: string;
  /** Human-readable description (from the #! line or first comment). */
  description: string;
  /** Source path, or a synthetic origin for a DB row. */
  filePath: string;
  /** Ordered list of steps to execute. */
  steps: DroneMacroStep[];
  /** Whether each positional arg (1..N) is required or optional. */
  argSpec: { position: number; required: boolean }[];
  /** Whether $$ (catch-all) is accepted. */
  hasCatchAll: boolean;
  /** Whether $$ is optional. */
  catchAllOptional: boolean;
  /**
   * Where this macro came from. Optional because `parseMacroFile` is a pure
   * parse of file content; the loader or provider assigns the origin.
   */
  source?: 'user' | 'project' | 'beacon' | 'coordinator';
  /** Provider precedence. Lower number wins. */
  precedence?: number;
};

/** Slash-command names that a macro must not shadow. */
export const RESERVED_MACRO_COMMANDS: readonly string[] = [
  '/exit',
  '/quit',
  '/help',
  '/clear',
  '/plugins',
  '/tools',
  '/systemprompt',
  '/tool',
  '/exec',
  '/debug',
  '/steer',
  '/btw',
];

/** Add the leading slash to a macro id. */
export function macroCommandName(id: string): string {
  return id.startsWith('/') ? id : `/${id}`;
}

/** Remove the leading slash from a macro command. */
export function macroId(command: string): string {
  return command.startsWith('/') ? command.slice(1) : command;
}

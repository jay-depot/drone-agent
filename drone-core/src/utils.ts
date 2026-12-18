// ── Utility functions ──────────────────────────────────────────────

import { access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { sep, join, win32, posix } from 'node:path';
import { homedir as osHomedir } from 'node:os';

import type { DroneLogger, DroneToolResult } from './session-types.js';

/**
 * Convert a simple glob pattern to a RegExp.
 * Supports `*` (match any sequence of characters) and `?` (match any single char).
 * The pattern is anchored to the full string.
 */
function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp(`^${escaped}$`);
}

/**
 * Match a name against a single glob pattern.
 * Supports `*` and `?` wildcards.
 */
export function matchGlob(pattern: string, name: string): boolean {
  return globToRegex(pattern).test(name);
}

/**
 * Filter a list of items by inclusion/exclusion glob patterns.
 *
 * - If `patterns` is empty or undefined, all items are returned.
 * - Patterns starting with `!` are exclusion patterns (the `!` is stripped).
 * - Items matching at least one inclusion pattern AND not matching any
 *   exclusion pattern are returned.
 * - If no inclusion patterns are given (all patterns are `!`-prefixed),
 *   all items are included by default (only exclusions apply).
 */
export function filterByGlobPatterns(
  items: string[],
  patterns: string[] | undefined
): string[] {
  if (!patterns || patterns.length === 0) {
    return [...items];
  }

  const inclusions: string[] = [];
  const exclusions: string[] = [];

  for (const pattern of patterns) {
    if (pattern.startsWith('!')) {
      exclusions.push(pattern.slice(1));
    } else {
      inclusions.push(pattern);
    }
  }

  const hasInclusions = inclusions.length > 0;

  return items.filter(item => {
    // Must match at least one inclusion pattern (or all items if no inclusions)
    if (hasInclusions && !inclusions.some(p => matchGlob(p, item))) {
      return false;
    }
    // Must not match any exclusion pattern
    if (exclusions.some(p => matchGlob(p, item))) {
      return false;
    }
    return true;
  });
}

// ── Logger factory ─────────────────────────────────────────────────

export function createConsoleLogger(
  scope: string,
  options: { toStderr?: boolean } = {}
): DroneLogger {
  const { toStderr = false } = options;
  return {
    info: message =>
      toStderr
        ? console.error(`[${scope}] ${message}`)
        : console.log(`[${scope}] ${message}`),
    warn: message => console.warn(`[${scope}] ${message}`),
    error: message => console.error(`[${scope}] ${message}`),
  };
}

export function getCanonicalToolName(
  pluginId: string,
  toolName: string
): string {
  return `${pluginId}__${toolName}`;
}

/**
 * Normalize a tool result (which may be a plain string or a structured
 * `DroneToolResult`) to its text content. Strings pass through unchanged;
 * structured results yield `.content`.
 */
export function toToolResultContent(result: string | DroneToolResult): string {
  return typeof result === 'string' ? result : result.content;
}

function executableExtensions(env: NodeJS.ProcessEnv): string[] {
  return process.platform === 'win32'
    ? (env.PATHEXT ?? '.EXE;.CMD;.BAT;.COM')
        .split(';')
        .map(ext => ext.toLowerCase())
    : [''];
}

async function resolveInDirectory(
  command: string,
  directory: string,
  extensions: string[]
): Promise<string | null> {
  for (const ext of extensions) {
    const candidate = join(directory, command + ext);
    try {
      await access(candidate, fsConstants.X_OK);
      return candidate;
    } catch {
      // Not in this directory; try the next extension or directory.
    }
  }
  return null;
}

/**
 * Returns true when `command` resolves to an executable file on PATH.
 * Respects absolute/relative paths and (on Windows) `PATHEXT`. We avoid
 * shelling out so the result is deterministic in tests.
 */
export async function commandExistsOnPath(
  command: string,
  env: NodeJS.ProcessEnv = process.env
): Promise<boolean> {
  if (!command) {
    return false;
  }
  if (command.includes(sep) || command.includes('/')) {
    try {
      await access(command, fsConstants.X_OK);
      return true;
    } catch {
      return false;
    }
  }

  const pathSep = process.platform === 'win32' ? ';' : ':';
  const extensions = executableExtensions(env);
  const directories = (env.PATH ?? '').split(pathSep).filter(Boolean);
  for (const directory of directories) {
    if (await resolveInDirectory(command, directory, extensions)) {
      return true;
    }
  }
  return false;
}

export interface DefaultStandardDirsOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  execPath?: string;
  homedir?: string;
}

/**
 * The standard install directories to probe when a bare command name is not on
 * PATH. A systemd user unit or a cron job starts with a small PATH. The list is
 * computed in the current process, so it does not depend on PATH.
 */
export function defaultStandardDirs(
  options: DefaultStandardDirsOptions = {}
): string[] {
  const {
    env = process.env,
    platform = process.platform,
    execPath = process.execPath,
    homedir = osHomedir(),
  } = options;

  const pathModule = platform === 'win32' ? win32 : posix;
  const dirs: string[] = [
    pathModule.dirname(execPath),
    pathModule.join(homedir, '.local', 'bin'),
  ];

  const pnpmHome =
    env.PNPM_HOME && env.PNPM_HOME.trim() !== ''
      ? env.PNPM_HOME
      : platform === 'win32'
        ? pathModule.join(
            env.LOCALAPPDATA ?? pathModule.join(homedir, 'AppData', 'Local'),
            'pnpm'
          )
        : platform === 'darwin'
          ? pathModule.join(homedir, 'Library', 'pnpm')
          : pathModule.join(homedir, '.local', 'share', 'pnpm');
  dirs.push(pathModule.join(pnpmHome, 'bin'));

  if (platform === 'win32') {
    dirs.push(
      pathModule.join(
        env.APPDATA ?? pathModule.join(homedir, 'AppData', 'Roaming'),
        'npm'
      )
    );
  } else {
    dirs.push('/usr/local/bin');
    if (platform === 'darwin') {
      dirs.push('/opt/homebrew/bin');
    }
  }

  return dirs;
}

export interface ResolveDroneExecutableOptions {
  commandName?: string;
  env?: NodeJS.ProcessEnv;
  fallbackArgv1?: string;
  /**
   * Override the standard install directories probed when PATH lookup fails.
   * Defaults to defaultStandardDirs({ env }). This is the test seam.
   */
  standardDirs?: string[];
}

function resolutionErrorMessage(
  commandName: string,
  fallbackArgv1: string | undefined,
  env: NodeJS.ProcessEnv
): string {
  const pathInEffect =
    env.PATH && env.PATH.trim() !== '' ? env.PATH : '(empty)';
  const fallback = fallbackArgv1 ? ` or fallback path "${fallbackArgv1}"` : '';
  return (
    `Unable to resolve executable "${commandName}" from PATH (${pathInEffect})` +
    `${fallback}, or the standard install directories. ` +
    `If it is installed, set its absolute path (gateway config "agentPath", ` +
    `beacon "--spawn-agent-path").`
  );
}

export async function resolveDroneExecutable(
  options: ResolveDroneExecutableOptions = {}
): Promise<string> {
  const {
    commandName = 'drone-agent',
    env = process.env,
    fallbackArgv1,
    standardDirs,
  } = options;

  if (await commandExistsOnPath(commandName, env)) {
    return commandName;
  }

  const isBareName = !commandName.includes(sep) && !commandName.includes('/');
  if (isBareName) {
    const extensions = executableExtensions(env);
    const dirs = standardDirs ?? defaultStandardDirs({ env });
    for (const directory of dirs) {
      const resolved = await resolveInDirectory(
        commandName,
        directory,
        extensions
      );
      if (resolved) {
        return resolved;
      }
    }
  }

  if (fallbackArgv1 && (await commandExistsOnPath(fallbackArgv1, env))) {
    return fallbackArgv1;
  }

  throw new Error(resolutionErrorMessage(commandName, fallbackArgv1, env));
}

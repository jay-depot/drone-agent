import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import path from 'node:path';
import { CONFIG_DIRECTORY_NAME } from './config.js';
import { writeFileAtomic } from '../shared/atomic-write.js';
import { withPathLock } from '../shared/keyed-lock.js';

const ENV_FILE_NAME = 'env';
const KEY_PATTERN = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type ParsedEnvFile = {
  /** Resolved `KEY` → value pairs from valid lines. */
  entries: Record<string, string>;
  /** 1-based line numbers that could not be parsed. */
  badLines: number[];
};

export type EnvFileLoadResult = {
  /** Names of variables that were set into process.env. */
  loaded: string[];
  /** Count of malformed lines that were skipped. */
  skipped: number;
};

/**
 * Resolve the env-file path. An explicit path wins outright. Otherwise the
 * file lives in the `.drone-agent` directory below the config dir (or the
 * home directory when no config dir is set).
 */
export function resolveEnvFilePath(
  configDir?: string,
  explicit?: string
): string {
  if (explicit) {
    return path.resolve(explicit);
  }
  const base = configDir ? path.resolve(configDir) : homedir();
  return path.join(base, CONFIG_DIRECTORY_NAME, ENV_FILE_NAME);
}

function stripOuterQuotes(value: string): string {
  if (value.length >= 2) {
    const first = value[0];
    const last = value[value.length - 1];
    if ((first === '"' || first === "'") && first === last) {
      return value.slice(1, -1);
    }
  }
  return value;
}

/**
 * Parse `KEY=VALUE` lines. Blank lines and `#` comments are ignored. A line
 * without `=` or with an invalid key is reported as bad. Matching outer quotes
 * around a value are stripped.
 */
export function parseEnvFile(contents: string): ParsedEnvFile {
  const entries: Record<string, string> = {};
  const badLines: number[] = [];

  const lines = contents.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const raw = lines[index].endsWith('\r')
      ? lines[index].slice(0, -1)
      : lines[index];
    const trimmed = raw.trim();
    if (trimmed.length === 0 || trimmed.startsWith('#')) {
      continue;
    }
    const equalsIndex = raw.indexOf('=');
    if (equalsIndex < 0) {
      badLines.push(index + 1);
      continue;
    }
    const key = raw.slice(0, equalsIndex).trim();
    if (!KEY_PATTERN.test(key)) {
      badLines.push(index + 1);
      continue;
    }
    const value = stripOuterQuotes(raw.slice(equalsIndex + 1).trim());
    entries[key] = value;
  }

  return { entries, badLines };
}

/**
 * Read an env file into `process.env`. A variable that is already set wins —
 * the loader never overwrites it. A missing file is a no-op. Malformed lines
 * are skipped with one warning each.
 */
export async function loadEnvFile(
  filePath: string,
  logger: { warn: (message: string) => void }
): Promise<EnvFileLoadResult> {
  let contents: string;
  try {
    contents = await readFile(filePath, 'utf-8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { loaded: [], skipped: 0 };
    }
    logger.warn(
      `Could not read env file ${filePath}: ${(error as Error).message}`
    );
    return { loaded: [], skipped: 0 };
  }

  const { entries, badLines } = parseEnvFile(contents);
  for (const lineNumber of badLines) {
    logger.warn(
      `Ignoring malformed line ${lineNumber} in env file ${filePath}.`
    );
  }

  const loaded: string[] = [];
  for (const [key, value] of Object.entries(entries)) {
    if (process.env[key] === undefined) {
      process.env[key] = value;
      loaded.push(key);
    }
  }

  return { loaded, skipped: badLines.length };
}

function formatValue(value: string): string {
  if (!/[\s#'"]/.test(value)) {
    return value;
  }
  if (value.includes('"')) {
    return `'${value}'`;
  }
  return `"${value}"`;
}

function lineKey(line: string): string | undefined {
  const equalsIndex = line.indexOf('=');
  if (equalsIndex < 0) {
    return undefined;
  }
  return line.slice(0, equalsIndex).trim();
}

/**
 * Set one `KEY=VALUE` in the env file, preserving every other line. The file
 * is written with mode `0600`, atomically. Serialized against other writers of
 * the same path.
 */
export async function upsertEnvVar(
  filePath: string,
  key: string,
  value: string
): Promise<void> {
  await withPathLock(filePath, async () => {
    let contents = '';
    try {
      contents = await readFile(filePath, 'utf-8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        throw error;
      }
    }

    const lines = contents.split('\n');
    if (lines.length > 0 && lines[lines.length - 1] === '') {
      lines.pop();
    }

    const nextLine = `${key}=${formatValue(value)}`;
    const existingIndex = lines.findIndex(line => lineKey(line) === key);
    if (existingIndex >= 0) {
      lines[existingIndex] = nextLine;
    } else {
      lines.push(nextLine);
    }

    await writeFileAtomic(filePath, lines.join('\n') + '\n', { mode: 0o600 });
  });
}

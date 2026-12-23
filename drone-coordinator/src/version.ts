import { readFile } from 'node:fs/promises';

const PACKAGE_JSON_URL = new URL('../package.json', import.meta.url);

let cachedVersion: Promise<string> | null = null;

/**
 * Read the coordinator package version from its own manifest.
 *
 * Resolved once per process, because the version cannot change while the
 * server runs; the cached promise also collapses concurrent first callers.
 * Falls back to 'unknown' when the manifest is missing or unreadable.
 */
export function readCoordinatorVersion(): Promise<string> {
  cachedVersion ??= readVersion();
  return cachedVersion;
}

async function readVersion(): Promise<string> {
  try {
    const raw = await readFile(PACKAGE_JSON_URL, 'utf-8');
    return (JSON.parse(raw) as { version?: string }).version ?? 'unknown';
  } catch {
    return 'unknown';
  }
}

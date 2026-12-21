import fsp from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { DEFAULT_LOCAL_NODE_DIRS } from 'drone-swarm-common';

let localNodeDirs: string[] = [...DEFAULT_LOCAL_NODE_DIRS];

export function setLocalNodeDirs(dirs: string[]): void {
  localNodeDirs = dirs;
}

export function getLocalNodeDirs(): string[] {
  return localNodeDirs;
}

function expand(dir: string): string {
  return dir.startsWith('~/') ? path.join(os.homedir(), dir.slice(2)) : dir;
}

const IDENTITY_FILENAMES = ['beacon-identity.json', 'node-identity.json'];

/**
 * True when `publicKey` is stored in an identity file inside one of the
 * configured local node data directories.
 */
export async function localNodeKeyMatches(publicKey: string): Promise<boolean> {
  if (!publicKey) return false;
  for (const dir of localNodeDirs) {
    const base = expand(dir);
    for (const filename of IDENTITY_FILENAMES) {
      try {
        const raw = await fsp.readFile(path.join(base, filename), 'utf-8');
        const data = JSON.parse(raw);
        if (data.publicKey === publicKey) return true;
      } catch {
        continue;
      }
    }
  }
  return false;
}

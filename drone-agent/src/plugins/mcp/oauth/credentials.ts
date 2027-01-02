import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { withKeyLock, withPathLock } from '../../../shared/keyed-lock.js';

export type McpPendingAuth = {
  codeVerifier: string;
  state: string;
  redirectUri: string;
};

export type McpAuthRecord = {
  /** Authorization-server issuer. From the validated AS metadata. */
  issuer: string;
  clientId: string;
  clientSecret?: string;
  authorizationServerUrl?: string;
  tokenEndpoint?: string;
  /** RFC 8707 resource indicator. */
  resource?: string;
  redirectUri: string;
  accessToken?: string;
  refreshToken?: string;
  /** Expiry in epoch milliseconds. */
  expiresAt?: number;
  scope?: string;
  /** In-flight flow values. Absent when no flow is in progress. */
  pending?: McpPendingAuth;
  /** Cached RFC 9728 / RFC 8414 discovery result, to skip re-discovery. */
  discoveryState?: unknown;
};

type McpAuthFile = {
  version: 1;
  servers: Record<string, McpAuthRecord>;
};

export function mcpAuthFilePath(): string {
  return join(homedir(), '.drone-agent', 'mcp', 'auth.json');
}

async function readFileContents(path: string): Promise<McpAuthFile> {
  let raw: string;
  try {
    raw = await readFile(path, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return { version: 1, servers: {} };
    }
    throw error;
  }
  try {
    const parsed = JSON.parse(raw) as McpAuthFile;
    return {
      version: 1,
      servers: parsed.servers ?? {},
    };
  } catch (error) {
    throw new Error(
      `MCP auth file at ${path} is not valid JSON; refusing to overwrite it. ` +
        `Fix or remove the file. (${(error as Error).message})`,
      { cause: error }
    );
  }
}

async function writeFileContents(
  path: string,
  file: McpAuthFile
): Promise<void> {
  await mkdir(dirname(path), { recursive: true });
  const tmpPath = `${path}.${process.pid}.${Date.now()}.tmp`;
  await writeFile(tmpPath, JSON.stringify(file, null, 2), { mode: 0o600 });
  await rename(tmpPath, path);
}

export async function readMcpAuthRecord(
  serverId: string
): Promise<McpAuthRecord | undefined> {
  const path = mcpAuthFilePath();
  const file = await withPathLock(path, () => readFileContents(path));
  return file.servers[serverId];
}

export async function writeMcpAuthRecord(
  serverId: string,
  record: McpAuthRecord
): Promise<void> {
  await withKeyLock(`mcp-auth:${serverId}`, async () => {
    const path = mcpAuthFilePath();
    await withPathLock(path, async () => {
      const file = await readFileContents(path);
      file.servers[serverId] = record;
      await writeFileContents(path, file);
    });
  });
}

export async function patchMcpAuthRecord(
  serverId: string,
  patch: Partial<McpAuthRecord>
): Promise<McpAuthRecord> {
  return withKeyLock(`mcp-auth:${serverId}`, async () => {
    const path = mcpAuthFilePath();
    return withPathLock(path, async () => {
      const file = await readFileContents(path);
      const current = file.servers[serverId] ?? {
        issuer: '',
        clientId: '',
        redirectUri: '',
      };
      const next: McpAuthRecord = { ...current, ...patch };
      file.servers[serverId] = next;
      await writeFileContents(path, file);
      return next;
    });
  });
}

export async function deleteMcpAuthRecord(serverId: string): Promise<void> {
  await withKeyLock(`mcp-auth:${serverId}`, async () => {
    const path = mcpAuthFilePath();
    await withPathLock(path, async () => {
      const file = await readFileContents(path);
      if (!(serverId in file.servers)) return;
      delete file.servers[serverId];
      if (Object.keys(file.servers).length === 0) {
        await rm(path, { force: true });
        return;
      }
      await writeFileContents(path, file);
    });
  });
}

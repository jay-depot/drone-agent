/**
 * @vitest-environment node
 *
 * Unit tests for the MCP OAuth credential store
 * (`src/plugins/mcp/oauth/credentials.ts`).
 *
 * `os.homedir` is redirected to a temp dir so the store never touches the
 * developer's real `~/.drone-agent/mcp/auth.json`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, stat, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const osState = vi.hoisted(() => ({ homeDir: '' }));

vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  const mocked = { ...actual, homedir: () => osState.homeDir };
  return { ...mocked, default: mocked };
});

const {
  mcpAuthFilePath,
  readMcpAuthRecord,
  writeMcpAuthRecord,
  patchMcpAuthRecord,
  deleteMcpAuthRecord,
} = await import('../src/plugins/mcp/oauth/credentials.js');

function makeRecord(overrides: Record<string, unknown> = {}) {
  return {
    issuer: 'https://auth.example.com',
    clientId: 'client-1',
    redirectUri: 'http://127.0.0.1:38123/callback',
    ...overrides,
  };
}

let homeDir: string;

beforeEach(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'mcp-auth-'));
  osState.homeDir = homeDir;
});

afterEach(async () => {
  await rm(homeDir, { recursive: true, force: true });
});

describe('mcp credential store', () => {
  it('resolves the auth file path under the home directory', () => {
    expect(mcpAuthFilePath()).toBe(
      join(homeDir, '.drone-agent', 'mcp', 'auth.json')
    );
  });

  it('round-trips a record through write then read', async () => {
    const record = makeRecord({ accessToken: 'tok-1', refreshToken: 'ref-1' });
    await writeMcpAuthRecord('github', record);
    const read = await readMcpAuthRecord('github');
    expect(read).toEqual(record);
  });

  it('returns undefined for an unknown server', async () => {
    expect(await readMcpAuthRecord('nope')).toBeUndefined();
  });

  it('patches one field and keeps the others', async () => {
    await writeMcpAuthRecord(
      'github',
      makeRecord({ accessToken: 'tok-1', scope: 'read' })
    );
    const patched = await patchMcpAuthRecord('github', {
      accessToken: 'tok-2',
    });
    expect(patched.accessToken).toBe('tok-2');
    expect(patched.clientId).toBe('client-1');
    expect(patched.scope).toBe('read');
    const read = await readMcpAuthRecord('github');
    expect(read?.accessToken).toBe('tok-2');
    expect(read?.clientId).toBe('client-1');
  });

  it('deletes a record and removes the file when empty', async () => {
    await writeMcpAuthRecord('github', makeRecord());
    await deleteMcpAuthRecord('github');
    expect(await readMcpAuthRecord('github')).toBeUndefined();
    await expect(stat(mcpAuthFilePath())).rejects.toMatchObject({
      code: 'ENOENT',
    });
  });

  it('keeps the file when other records remain after a delete', async () => {
    await writeMcpAuthRecord('github', makeRecord());
    await writeMcpAuthRecord('gitlab', makeRecord({ clientId: 'client-2' }));
    await deleteMcpAuthRecord('github');
    expect(await readMcpAuthRecord('gitlab')).toBeDefined();
    expect(await readMcpAuthRecord('github')).toBeUndefined();
  });

  it('writes the file with mode 0600', async () => {
    await writeMcpAuthRecord('github', makeRecord());
    const info = await stat(mcpAuthFilePath());
    expect(info.mode & 0o777).toBe(0o600);
  });

  it('keeps both changes when two writes to one server run concurrently', async () => {
    await writeMcpAuthRecord('github', makeRecord());
    await Promise.all([
      patchMcpAuthRecord('github', { accessToken: 'tok-a' }),
      patchMcpAuthRecord('github', { refreshToken: 'ref-b' }),
    ]);
    const read = await readMcpAuthRecord('github');
    expect(read?.accessToken).toBe('tok-a');
    expect(read?.refreshToken).toBe('ref-b');
  });

  it('throws on a damaged file instead of overwriting it', async () => {
    await writeMcpAuthRecord('github', makeRecord());
    const path = mcpAuthFilePath();
    const raw = await readFile(path, 'utf8');
    await writeFile(path, `${raw}corrupt`, { mode: 0o600 });
    await expect(readMcpAuthRecord('github')).rejects.toThrow(/not valid JSON/);
  });
});

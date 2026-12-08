/**
 * @vitest-environment node
 *
 * Unit tests for the SDK `OAuthClientProvider` adapter
 * (`src/plugins/mcp/oauth/provider.ts`).
 *
 * `os.homedir` is redirected to a temp dir so the provider's store reads and
 * writes never touch the developer's real credential file.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const osState = vi.hoisted(() => ({ homeDir: '' }));

vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  const mocked = { ...actual, homedir: () => osState.homeDir };
  return { ...mocked, default: mocked };
});

const { createMcpOAuthProvider } = await import(
  '../src/plugins/mcp/oauth/provider.js'
);
const { readMcpAuthRecord } = await import(
  '../src/plugins/mcp/oauth/credentials.js'
);

function makeProvider() {
  return createMcpOAuthProvider({
    serverId: 'github',
    serverUrl: 'https://example.com/mcp',
    clientName: 'drone-agent',
    redirectUrl: 'http://127.0.0.1:38123/callback',
    onRedirect: () => {},
  });
}

let homeDir: string;

beforeEach(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'mcp-oauth-provider-'));
  osState.homeDir = homeDir;
});

afterEach(async () => {
  await rm(homeDir, { recursive: true, force: true });
});

describe('mcp oauth provider', () => {
  it('returns undefined from clientInformation on an empty store', async () => {
    const provider = makeProvider();
    expect(await provider.clientInformation()).toBeUndefined();
  });

  it('round-trips client information through saveClientInformation', async () => {
    const provider = makeProvider();
    await provider.saveClientInformation!({
      client_id: 'client-xyz',
      client_secret: 'secret-xyz',
      issuer: 'https://auth.example.com',
    });
    const info = await provider.clientInformation();
    expect(info?.client_id).toBe('client-xyz');
    expect(info?.client_secret).toBe('secret-xyz');
    expect(info?.issuer).toBe('https://auth.example.com');
  });

  it('computes expiresAt from expires_in when saving tokens', async () => {
    const provider = makeProvider();
    const before = Date.now();
    await provider.saveTokens({
      access_token: 'tok',
      token_type: 'Bearer',
      expires_in: 3600,
    });
    const record = await readMcpAuthRecord('github');
    expect(record?.accessToken).toBe('tok');
    expect(record?.expiresAt).toBeGreaterThanOrEqual(before + 3600 * 1000);
    expect(record?.expiresAt).toBeLessThanOrEqual(
      Date.now() + 3600 * 1000 + 1000
    );
  });

  it('throws from codeVerifier when no pending verifier is stored', async () => {
    const provider = makeProvider();
    await expect(provider.codeVerifier()).rejects.toThrow(/code verifier/);
  });

  it('keeps the stored issuer when saving tokens without one', async () => {
    const provider = makeProvider();
    await provider.saveClientInformation!({
      client_id: 'client-xyz',
      issuer: 'https://auth.example.com',
    });
    await provider.saveTokens({
      access_token: 'tok',
      token_type: 'Bearer',
    });
    const record = await readMcpAuthRecord('github');
    expect(record?.issuer).toBe('https://auth.example.com');
  });

  it('persists and returns a PKCE code verifier', async () => {
    const provider = makeProvider();
    await provider.saveCodeVerifier('verifier-abc');
    expect(await provider.codeVerifier()).toBe('verifier-abc');
  });
});

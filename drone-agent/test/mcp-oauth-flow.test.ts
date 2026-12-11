/**
 * @vitest-environment node
 *
 * Tests for the MCP OAuth authorize flow
 * (`src/plugins/mcp/oauth/flow.ts`) and the loopback callback listener
 * (`src/plugins/mcp/oauth/callback-server.ts`).
 *
 * `os.homedir` is redirected to a temp dir so the flow's credential reads and
 * writes never touch the developer's real store.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DroneLogger } from 'drone-core';
import { createMockFetch } from './mcp-fake-server.js';

const osState = vi.hoisted(() => ({ homeDir: '' }));

vi.mock('node:os', async importOriginal => {
  const actual = await importOriginal<typeof import('node:os')>();
  const mocked = { ...actual, homedir: () => osState.homeDir };
  return { ...mocked, default: mocked };
});

const { resolveRedirectBase, runMcpAuthorize } =
  await import('../src/plugins/mcp/oauth/flow.js');
const { startMcpCallbackServer } =
  await import('../src/plugins/mcp/oauth/callback-server.js');
const { readMcpAuthRecord, writeMcpAuthRecord } =
  await import('../src/plugins/mcp/oauth/credentials.js');

const silentLogger: DroneLogger = {
  info: () => {},
  warn: () => {},
  error: () => {},
};

const ORIGINAL_FETCH = globalThis.fetch;

function httpGet(url: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = http.request(url, res => {
      let body = '';
      res.on('data', chunk => {
        body += String(chunk);
      });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

let homeDir: string;

beforeEach(async () => {
  homeDir = await mkdtemp(join(tmpdir(), 'mcp-oauth-flow-'));
  osState.homeDir = homeDir;
  delete process.env.DRONE_OAUTH_CALLBACK_URI_BASE;
});

afterEach(async () => {
  await rm(homeDir, { recursive: true, force: true });
  delete process.env.DRONE_OAUTH_CALLBACK_URI_BASE;
  globalThis.fetch = ORIGINAL_FETCH;
});

describe('resolveRedirectBase', () => {
  it('derives a stable loopback port when nothing is set', () => {
    const first = resolveRedirectBase({ serverId: 'github' });
    const second = resolveRedirectBase({ serverId: 'github' });
    expect('port' in first && 'port' in second).toBe(true);
    if (!('port' in first) || !('port' in second))
      throw new Error('unreachable');
    expect(first.port).toBe(second.port);
    expect(first.port).toBeGreaterThanOrEqual(38000);
    expect(first.port).toBeLessThan(39000);
    expect(first.bindHost).toBe('127.0.0.1');
  });

  it('honours an explicit configured port', () => {
    const resolved = resolveRedirectBase({
      serverId: 'github',
      configuredPort: 45000,
    });
    if (!('port' in resolved)) throw new Error('unreachable');
    expect(resolved.port).toBe(45000);
  });

  it('binds 127.0.0.1 for a loopback env base with a port', () => {
    process.env.DRONE_OAUTH_CALLBACK_URI_BASE = 'http://127.0.0.1:4000';
    const resolved = resolveRedirectBase({ serverId: 'github' });
    if (!('port' in resolved)) throw new Error('unreachable');
    expect(resolved.bindHost).toBe('127.0.0.1');
    expect(resolved.port).toBe(4000);
    expect(resolved.warning).toBeUndefined();
  });

  it('binds 0.0.0.0 for a non-loopback env base with a port', () => {
    process.env.DRONE_OAUTH_CALLBACK_URI_BASE = 'https://example.com:4000';
    const resolved = resolveRedirectBase({ serverId: 'github' });
    if (!('port' in resolved)) throw new Error('unreachable');
    expect(resolved.bindHost).toBe('0.0.0.0');
    expect(resolved.port).toBe(4000);
  });

  it('returns paste-back only for an env base with no port', () => {
    process.env.DRONE_OAUTH_CALLBACK_URI_BASE = 'http://127.0.0.1';
    const resolved = resolveRedirectBase({ serverId: 'github' });
    expect('pasteBackOnly' in resolved && resolved.pasteBackOnly).toBe(true);
  });

  it('warns on an http non-loopback base but still returns a port', () => {
    process.env.DRONE_OAUTH_CALLBACK_URI_BASE = 'http://example.com:4000';
    const resolved = resolveRedirectBase({ serverId: 'github' });
    if (!('port' in resolved)) throw new Error('unreachable');
    expect(resolved.warning).toContain('clear text');
    expect(resolved.port).toBe(4000);
  });
});

describe('callback listener', () => {
  it('resolves the result for a matching state', async () => {
    const server = await startMcpCallbackServer({
      bindHost: '127.0.0.1',
      port: 0,
      expectedState: 'good-state',
      timeoutMs: 2000,
      logger: silentLogger,
    });
    const response = await httpGet(
      `${server.redirectUri}?code=CODE-1&state=good-state`
    );
    expect(response.status).toBe(200);
    const result = await server.result;
    expect(result.code).toBe('CODE-1');
    expect(result.state).toBe('good-state');
    await server.close();
  });

  it('rejects a mismatching state and keeps waiting', async () => {
    const server = await startMcpCallbackServer({
      bindHost: '127.0.0.1',
      port: 0,
      expectedState: 'good-state',
      timeoutMs: 2000,
      logger: silentLogger,
    });
    const bad = await httpGet(
      `${server.redirectUri}?code=CODE-X&state=wrong-state`
    );
    expect(bad.status).toBe(400);
    const good = await httpGet(
      `${server.redirectUri}?code=CODE-2&state=good-state`
    );
    expect(good.status).toBe(200);
    const result = await server.result;
    expect(result.code).toBe('CODE-2');
    await server.close();
  });
});

describe('authorize flow', () => {
  it('throws and stores no token on a bad callback state', async () => {
    await writeMcpAuthRecord('demo', {
      issuer: 'http://localhost:9999',
      clientId: 'client-abc',
      redirectUri: 'http://127.0.0.1/callback',
      pending: {
        codeVerifier: 'verifier',
        state: 'good-state',
        redirectUri: 'http://127.0.0.1/callback',
      },
    });
    await expect(
      runMcpAuthorize({
        serverId: 'demo',
        serverUrl: 'http://localhost:9999/mcp',
        oauthConfig: { enabled: true },
        callbackUrl: 'http://127.0.0.1/callback?code=C&state=wrong-state',
        logger: silentLogger,
      })
    ).rejects.toThrow(/state mismatch/);
    const record = await readMcpAuthRecord('demo');
    expect(record?.accessToken).toBeUndefined();
  });

  it('completes a phase 1 to phase 2 exchange and stores a token', async () => {
    const mock = createMockFetch({
      protectedResourceMetadata: {
        resource: 'http://localhost:9999/mcp',
        authorization_servers: ['http://localhost:9999'],
      },
      authorizationServerMetadata: {
        issuer: 'http://localhost:9999',
        authorization_endpoint: 'http://localhost:9999/authorize',
        token_endpoint: 'http://localhost:9999/token',
        registration_endpoint: 'http://localhost:9999/register',
        response_types_supported: ['code'],
      },
      clientRegistrationResponse: {
        client_id: 'client-abc',
        redirect_uris: ['http://127.0.0.1/callback'],
        token_endpoint_auth_method: 'none',
      },
      tokenResponse: {
        access_token: 'tok-123',
        token_type: 'Bearer',
        expires_in: 3600,
        refresh_token: 'ref-123',
      },
    });
    globalThis.fetch = mock.fetch;

    process.env.DRONE_OAUTH_CALLBACK_URI_BASE = 'http://127.0.0.1';

    const phase1 = await runMcpAuthorize({
      serverId: 'demo',
      serverUrl: 'http://localhost:9999/mcp',
      oauthConfig: { enabled: true },
      logger: silentLogger,
    });
    expect(phase1.status).toBe('redirect');
    if (phase1.status !== 'redirect') throw new Error('unreachable');
    const authorizationUrl = new URL(phase1.authorizationUrl);
    const state = authorizationUrl.searchParams.get('state');
    expect(state).toBeTruthy();

    const phase2 = await runMcpAuthorize({
      serverId: 'demo',
      serverUrl: 'http://localhost:9999/mcp',
      oauthConfig: { enabled: true },
      callbackUrl: `http://127.0.0.1/callback?code=CODE-1&state=${state}`,
      logger: silentLogger,
    });
    expect(phase2.status).toBe('authorized');

    const record = await readMcpAuthRecord('demo');
    expect(record?.accessToken).toBe('tok-123');
    expect(record?.refreshToken).toBe('ref-123');
    expect(record?.expiresAt).toBeGreaterThan(Date.now());
    expect(record?.issuer).toBe('http://localhost:9999');
  });

  it('omits the resource parameter when resourceIndicator is false', async () => {
    const mock = createMockFetch({
      protectedResourceMetadata: {
        resource: 'http://localhost:9999/mcp',
        authorization_servers: ['http://localhost:9999'],
      },
      authorizationServerMetadata: {
        issuer: 'http://localhost:9999',
        authorization_endpoint: 'http://localhost:9999/authorize',
        token_endpoint: 'http://localhost:9999/token',
        registration_endpoint: 'http://localhost:9999/register',
        response_types_supported: ['code'],
      },
      clientRegistrationResponse: {
        client_id: 'client-abc',
        redirect_uris: ['http://127.0.0.1/callback'],
        token_endpoint_auth_method: 'none',
      },
      tokenResponse: {
        access_token: 'tok-123',
        token_type: 'Bearer',
        expires_in: 3600,
      },
    });
    globalThis.fetch = mock.fetch;
    process.env.DRONE_OAUTH_CALLBACK_URI_BASE = 'http://127.0.0.1';

    const phase1 = await runMcpAuthorize({
      serverId: 'demo',
      serverUrl: 'http://localhost:9999/mcp',
      oauthConfig: { enabled: true, resourceIndicator: false },
      logger: silentLogger,
    });
    if (phase1.status !== 'redirect') throw new Error('unreachable');
    const authorizationUrl = new URL(phase1.authorizationUrl);
    expect(authorizationUrl.searchParams.has('resource')).toBe(false);
    const state = authorizationUrl.searchParams.get('state');

    await runMcpAuthorize({
      serverId: 'demo',
      serverUrl: 'http://localhost:9999/mcp',
      oauthConfig: { enabled: true, resourceIndicator: false },
      callbackUrl: `http://127.0.0.1/callback?code=CODE-1&state=${state}`,
      logger: silentLogger,
    });
    const tokenRequest = mock.requests.find(r => r.url.endsWith('/token'));
    expect(tokenRequest?.rawBody ?? '').not.toContain('resource=');
  });
});

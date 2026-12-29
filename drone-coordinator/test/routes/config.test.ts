import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { setupDb, teardownDb } from '../setup.js';
import { buildTestApp } from '../app-helper.js';
import type { FastifyInstance } from 'fastify';
import { maskMcpServerEntry, maskSecretValue } from '../../src/mask.js';
import {
  upsertCoordinatorConfig,
  getCoordinatorConfig,
  listCoordinatorConfig,
  deleteCoordinatorConfig,
  upsertSecret,
} from '../../src/db/index.js';

let app: FastifyInstance;

beforeEach(async () => {
  await setupDb();
  app = await buildTestApp();
});

afterEach(async () => {
  await app.close();
  await teardownDb();
});

describe('CoordinatorConfig DB', () => {
  it('upserts a config entry and reads it back', () => {
    const entry = upsertCoordinatorConfig({
      key: 'llm.active',
      value: JSON.stringify('openai/gpt-5.3-codex'),
      secret: false,
    });
    expect(entry.key).toBe('llm.active');
    expect(entry.secret).toBe(false);

    const fetched = getCoordinatorConfig('llm.active');
    expect(fetched).toBeDefined();
    expect(fetched!.value).toBe('"openai/gpt-5.3-codex"');
  });

  it('upsert preserves createdAt and updates updatedAt', async () => {
    const first = upsertCoordinatorConfig({
      key: 'compaction.enabled',
      value: 'true',
    });
    await new Promise(r => setTimeout(r, 5));
    const second = upsertCoordinatorConfig({
      key: 'compaction.enabled',
      value: 'false',
      description: 'tuned down',
    });
    expect(second.createdAt).toBe(first.createdAt);
    expect(second.updatedAt).toBeGreaterThanOrEqual(first.updatedAt);
    expect(second.description).toBe('tuned down');
  });

  it('lists all config entries ordered by key', () => {
    upsertCoordinatorConfig({ key: 'llm.active', value: '"a"' });
    upsertCoordinatorConfig({ key: 'compaction.enabled', value: 'true' });
    const list = listCoordinatorConfig();
    expect(list.map(e => e.key)).toEqual(['compaction.enabled', 'llm.active']);
  });

  it('deletes a config entry', () => {
    upsertCoordinatorConfig({ key: 'llm.active', value: '"a"' });
    expect(deleteCoordinatorConfig('llm.active')).toBe(true);
    expect(getCoordinatorConfig('llm.active')).toBeUndefined();
    expect(deleteCoordinatorConfig('llm.active')).toBe(false);
  });

  it('defaults secret to false', () => {
    upsertCoordinatorConfig({ key: 'llm.reasoningLevel', value: '"high"' });
    expect(getCoordinatorConfig('llm.reasoningLevel')!.secret).toBe(false);
  });
});

describe('CoordinatorConfig Routes', () => {
  it('GET /api/config lists entries with secret values masked', async () => {
    upsertCoordinatorConfig({
      key: 'providers.openai',
      value: JSON.stringify({ apiKey: 'sk-secret-1234' }),
      secret: true,
    });
    upsertCoordinatorConfig({
      key: 'llm.active',
      value: JSON.stringify('openai/gpt-5.3-codex'),
    });

    const res = await app.inject({ method: 'GET', url: '/api/config' });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as Array<{
      key: string;
      value: string;
      secret: boolean;
    }>;
    expect(body.length).toBe(2);
    const provider = body.find(e => e.key === 'providers.openai')!;
    expect(provider.secret).toBe(true);
    // apiKey is masked, last 4 preserved.
    expect(provider.value).toContain('••••1234');
    expect(provider.value).not.toContain('sk-secret-1234');
    const active = body.find(e => e.key === 'llm.active')!;
    expect(active.secret).toBe(false);
    expect(active.value).toBe('"openai/gpt-5.3-codex"');
  });

  it('GET /api/config/:key returns a single masked entry', async () => {
    upsertCoordinatorConfig({
      key: 'providers.openai',
      value: JSON.stringify({ apiKey: 'sk-secret-xyz' }),
      secret: true,
    });
    const res = await app.inject({
      method: 'GET',
      url: '/api/config/providers.openai',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as { value: string };
    // Masked: `••••` + last 4 chars of the apiKey (`-xyz`).
    expect(body.value).toContain('••••-xyz');
    expect(body.value).not.toContain('sk-secret-xyz');
  });

  it('GET /api/config/:key returns 404 for missing key', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/api/config/nonexistent.key',
    });
    expect(res.statusCode).toBe(404);
  });

  it('PUT /api/config/:key accepts an allowlisted key and upserts', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.anthropic',
      payload: {
        value: JSON.stringify({ apiKey: 'sk-ant-test' }),
        secret: true,
        description: 'Anthropic provider',
      },
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as {
      key: string;
      secret: boolean;
      value: string;
    };
    expect(body.key).toBe('providers.anthropic');
    expect(body.secret).toBe(true);
    expect(body.value).toContain('••••test');
    expect(body.value).not.toContain('sk-ant-test');

    const stored = getCoordinatorConfig('providers.anthropic')!;
    expect(stored.value).toBe(JSON.stringify({ apiKey: 'sk-ant-test' }));
  });

  it('PUT /api/config/:key rejects a non-allowlisted key with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/system.prompt',
      payload: { value: JSON.stringify('hacked') },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('not distributable');
    expect(body.error).toContain('providers.*');
  });

  it('PUT /api/config/:key requires a string value', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/llm.active',
      payload: { value: 42 },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toContain('JSON string');
  });

  it('PUT /api/config/:key accepts a valid providers JSON object', async () => {
    upsertSecret({ name: 'OPENROUTER_KEY', value: 'sk-or-v1-test' });
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.openrouter',
      payload: {
        value: JSON.stringify({
          protocol: 'openrouter',
          baseUrl: 'https://openrouter.ai/api/v1',
          apiKey: '${secret:OPENROUTER_KEY}',
        }),
      },
    });
    expect(res.statusCode).toBe(200);
    expect(getCoordinatorConfig('providers.openrouter')).toBeDefined();
  });

  it('PUT /api/config/:key rejects an unparseable providers value with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.openrouter',
      payload: {
        value: `{
  "protocol": "openrouter",
  "apiKey": "sk-or-v1-abc",
}`,
      },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('must be a JSON object');
    // The agent drops unparseable underlay rows silently; nothing may be
    // stored that the swarm cannot consume.
    expect(getCoordinatorConfig('providers.openrouter')).toBeUndefined();
  });

  it('PUT /api/config/:key rejects a providers JSON array with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.openrouter',
      payload: { value: JSON.stringify([{ protocol: 'openrouter' }]) },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('not a JSON object');
  });

  it('PUT /api/config/:key leaves non-providers keys unvalidated', async () => {
    // llm.active stores a bare JSON string; the providers.* object rule
    // must not apply to other allowlisted keys.
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/llm.active',
      payload: { value: JSON.stringify('openrouter/gpt-5.3-codex') },
    });
    expect(res.statusCode).toBe(200);
  });

  it('PUT /api/config/:key accepts a valid streamable_http MCP server entry', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/mcp.servers.remote',
      payload: {
        value: JSON.stringify({
          transport: 'streamable_http',
          url: 'https://example.test/mcp',
        }),
      },
    });
    expect(res.statusCode).toBe(200);
    expect(getCoordinatorConfig('mcp.servers.remote')).toBeDefined();
  });

  it('PUT /api/config/:key rejects a deep mcp.servers key with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/mcp.servers.remote.headers',
      payload: { value: JSON.stringify({ Authorization: 'Bearer x' }) },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('whole entry');
    expect(getCoordinatorConfig('mcp.servers.remote.headers')).toBeUndefined();
  });

  it('PUT /api/config/:key rejects a stdio MCP entry with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/mcp.servers.local',
      payload: {
        value: JSON.stringify({ command: 'node', args: ['server.js'] }),
      },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('stdio');
    expect(getCoordinatorConfig('mcp.servers.local')).toBeUndefined();
  });

  it('PUT /api/config/:key rejects an MCP entry with no url with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/mcp.servers.remote',
      payload: { value: JSON.stringify({ transport: 'streamable_http' }) },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('url');
  });

  it('PUT /api/config/:key rejects a non-object MCP value with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/mcp.servers.remote',
      payload: { value: JSON.stringify('nope') },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('not a JSON object');
  });

  it('PUT /api/config/:key rejects an unparseable MCP value with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/mcp.servers.remote',
      payload: { value: '{ "transport": "streamable_http", }' },
    });
    expect(res.statusCode).toBe(400);
    const body = JSON.parse(res.body) as { error: string };
    expect(body.error).toContain('must be a JSON object');
  });

  it('PUT /api/config/:key keeps the write-only secret sentinel for providers rows', async () => {
    upsertCoordinatorConfig({
      key: 'providers.legacy',
      value: JSON.stringify({ apiKey: 'sk-legacy' }),
      secret: true,
    });
    // Omitted value on an existing secret row means "keep current" — the
    // JSON validation must not reject the empty sentinel.
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.legacy',
      payload: { description: 'rotate later' },
    });
    expect(res.statusCode).toBe(200);
    expect(getCoordinatorConfig('providers.legacy')!.value).toBe(
      JSON.stringify({ apiKey: 'sk-legacy' })
    );
  });

  it('DELETE /api/config/:key deletes an entry', async () => {
    upsertCoordinatorConfig({ key: 'llm.active', value: '"a"' });
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/config/llm.active',
    });
    expect(res.statusCode).toBe(200);
    expect(JSON.parse(res.body).success).toBe(true);
    expect(getCoordinatorConfig('llm.active')).toBeUndefined();
  });

  it('DELETE /api/config/:key returns 404 for missing key', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/api/config/llm.active',
    });
    expect(res.statusCode).toBe(404);
  });
});

describe('maskSecretValue', () => {
  it('preserves ${VAR} templates verbatim (scalar)', () => {
    expect(maskSecretValue('${OPENROUTER_API_KEY}')).toBe(
      '${OPENROUTER_API_KEY}'
    );
  });

  it('preserves ${VAR} templates inside provider JSON apiKey fields', () => {
    const value = JSON.stringify({
      protocol: 'openrouter',
      apiKey: '${OPENROUTER_API_KEY}',
    });
    expect(maskSecretValue(value)).toBe(value);
  });

  it('masks plain scalar secrets to bullets + last 4', () => {
    expect(maskSecretValue('sk-plain-secret-1234')).toBe('••••1234');
  });

  it('masks short scalars fully', () => {
    expect(maskSecretValue('abc')).toBe('••••');
  });

  it('masks nested provider apiKey fields', () => {
    expect(maskSecretValue(JSON.stringify({ apiKey: 'sk-secret-5678' }))).toBe(
      JSON.stringify({ apiKey: '••••5678' })
    );
  });

  it('masks strings that only embed a template mid-string', () => {
    expect(maskSecretValue('prefix ${VAR}')).toBe('••••VAR}');
  });
});

describe('maskMcpServerEntry', () => {
  it('masks every headers and env value when the row is secret', () => {
    const value = JSON.stringify({
      transport: 'streamable_http',
      url: 'https://example.test/mcp',
      headers: { 'X-Custom': 'plainvalue-1234' },
      env: { TOKEN: 'envvalue-5678' },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, true)) as Record<
      string,
      unknown
    >;
    expect((masked.headers as Record<string, string>)['X-Custom']).toBe(
      '••••1234'
    );
    expect((masked.env as Record<string, string>).TOKEN).toBe('••••5678');
    expect(masked.url).toBe('https://example.test/mcp');
  });

  it('masks an Authorization header even on a non-secret row', () => {
    const value = JSON.stringify({
      transport: 'streamable_http',
      url: 'https://example.test/mcp',
      headers: {
        Authorization: 'Bearer sk-live-abcd1234',
        'X-Trace': 'keep-me',
      },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, false)) as Record<
      string,
      unknown
    >;
    const headers = masked.headers as Record<string, string>;
    expect(headers.Authorization).toBe('••••1234');
    expect(headers['X-Trace']).toBe('keep-me');
  });

  it('masks a *-key header on a non-secret row', () => {
    const value = JSON.stringify({
      headers: { 'x-api-key': 'secretvalue-9999' },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, false)) as Record<
      string,
      unknown
    >;
    expect((masked.headers as Record<string, string>)['x-api-key']).toBe(
      '••••9999'
    );
  });

  it('leaves a non-secret env value alone', () => {
    const value = JSON.stringify({
      env: { PATH: '/usr/bin' },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, false)) as Record<
      string,
      unknown
    >;
    expect((masked.env as Record<string, string>).PATH).toBe('/usr/bin');
  });

  it('masks auth.clientSecret but not auth.clientId', () => {
    const value = JSON.stringify({
      auth: { enabled: true, clientId: 'public-id', clientSecret: 'shh-1234' },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, false)) as Record<
      string,
      unknown
    >;
    const auth = masked.auth as Record<string, string>;
    expect(auth.clientSecret).toBe('••••1234');
    expect(auth.clientId).toBe('public-id');
  });

  it('preserves a whole-value ${VAR} header template', () => {
    const value = JSON.stringify({
      headers: { Authorization: '${MCP_TOKEN}' },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, true)) as Record<
      string,
      unknown
    >;
    expect((masked.headers as Record<string, string>).Authorization).toBe(
      '${MCP_TOKEN}'
    );
  });

  it('still masks a credential when a sibling header is not a string', () => {
    const value = JSON.stringify({
      headers: {
        Authorization: 'Bearer sk-live-SECRET1234',
        'X-Num': 5,
      },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, true)) as Record<
      string,
      unknown
    >;
    const headers = masked.headers as Record<string, unknown>;
    expect(headers.Authorization).toBe('••••1234');
    expect(headers['X-Num']).toBe('••••');
  });

  it('masks a nested object header value rather than passing it through', () => {
    const value = JSON.stringify({
      headers: { 'X-Auth': { token: 'sk-live-SECRET1234' } },
    });
    const masked = JSON.parse(maskMcpServerEntry(value, true)) as Record<
      string,
      unknown
    >;
    const headers = masked.headers as Record<string, unknown>;
    expect(headers['X-Auth']).toBe('••••');
  });
});

describe('Config secret-reference validation + distribution', () => {
  it('PUT rejects a reference to an unknown stored secret with 400', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.openai',
      payload: { value: JSON.stringify({ apiKey: '${secret:MISSING}' }) },
    });
    expect(res.statusCode).toBe(400);
    expect(JSON.parse(res.body).error).toContain('MISSING');
    expect(getCoordinatorConfig('providers.openai')).toBeUndefined();
  });

  it('PUT accepts a reference to a known stored secret', async () => {
    upsertSecret({ name: 'KNOWN', value: 'sk-known-1234' });
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.openai',
      payload: { value: JSON.stringify({ apiKey: '${secret:KNOWN}' }) },
    });
    expect(res.statusCode).toBe(200);
  });

  it('PUT with an omitted/empty value keeps the current stored secret', async () => {
    upsertCoordinatorConfig({
      key: 'providers.openai',
      value: '{"apiKey":"sk-current-9999"}',
      secret: true,
    });
    const res = await app.inject({
      method: 'PUT',
      url: '/api/config/providers.openai',
      payload: { description: 'new desc' },
    });
    expect(res.statusCode).toBe(200);
    const stored = getCoordinatorConfig('providers.openai')!;
    expect(stored.value).toBe('{"apiKey":"sk-current-9999"}');
    expect(stored.description).toBe('new desc');
  });

  it('GET /config/distribution resolves refs and flags containsSecrets', async () => {
    upsertSecret({ name: 'KNOWN', value: 'sk-real-1234' });
    upsertCoordinatorConfig({
      key: 'providers.openai',
      value: JSON.stringify({ apiKey: '${secret:KNOWN}' }),
    });
    upsertCoordinatorConfig({ key: 'llm.active', value: '"openai/main"' });

    const res = await app.inject({
      method: 'GET',
      url: '/api/config/distribution',
    });
    expect(res.statusCode).toBe(200);
    const body = JSON.parse(res.body) as {
      entries: Array<{ key: string; value: string; containsSecrets: boolean }>;
    };
    const provider = body.entries.find(e => e.key === 'providers.openai')!;
    expect(provider.value).toContain('sk-real-1234');
    expect(provider.containsSecrets).toBe(true);
    const active = body.entries.find(e => e.key === 'llm.active')!;
    expect(active.containsSecrets).toBe(false);
  });

  it('GET /config/distribution drops rows with dangling references', async () => {
    upsertCoordinatorConfig({
      key: 'providers.broken',
      value: '{"apiKey":"${secret:GONE}"}',
    });
    upsertCoordinatorConfig({ key: 'llm.active', value: '"x"' });
    const res = await app.inject({
      method: 'GET',
      url: '/api/config/distribution',
    });
    const body = JSON.parse(res.body) as { entries: Array<{ key: string }> };
    expect(
      body.entries.find(e => e.key === 'providers.broken')
    ).toBeUndefined();
    expect(body.entries.find(e => e.key === 'llm.active')).toBeDefined();
  });
});

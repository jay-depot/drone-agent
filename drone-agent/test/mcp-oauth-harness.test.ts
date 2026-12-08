/**
 * @vitest-environment node
 *
 * Smoke test for the OAuth extensions to the MCP fetch harness
 * (`mcp-fake-server.ts`). Proves the harness can:
 *  - return an HTTP error for the first N requests to a method, then succeed,
 *  - attach a `WWW-Authenticate` header to that error,
 *  - serve well-known OAuth metadata.
 *
 * Without this, the 401 path has no test that can fail.
 */

import { describe, expect, it } from 'vitest';
import { createMockFetch } from './mcp-fake-server.js';

describe('mcp oauth harness', () => {
  it('returns a 401 with WWW-Authenticate, then 200 on the next request', async () => {
    const mock = createMockFetch({
      httpErrorThenOk: {
        'tools/list': {
          status: 401,
          times: 1,
          headers: {
            'WWW-Authenticate':
              'Bearer resource_metadata="http://localhost:9999/.well-known/oauth-protected-resource"',
          },
        },
      },
    });

    const first = await mock.fetch('http://localhost:9999/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    });
    expect(first.status).toBe(401);
    expect(first.headers.get('www-authenticate')).toContain(
      'resource_metadata'
    );

    const second = await mock.fetch('http://localhost:9999/mcp', {
      method: 'POST',
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' }),
    });
    expect(second.status).toBe(200);
    const body = JSON.parse(await second.text()) as { result?: unknown };
    expect(body.result).toBeDefined();
  });

  it('serves protected-resource metadata from the well-known path', async () => {
    const metadata = {
      resource: 'http://localhost:9999/mcp',
      authorization_servers: ['http://localhost:9999'],
    };
    const mock = createMockFetch({ protectedResourceMetadata: metadata });

    const response = await mock.fetch(
      'http://localhost:9999/.well-known/oauth-protected-resource',
      { method: 'GET' }
    );
    expect(response.status).toBe(200);
    const body = JSON.parse(await response.text()) as typeof metadata;
    expect(body.authorization_servers).toEqual(['http://localhost:9999']);
  });
});

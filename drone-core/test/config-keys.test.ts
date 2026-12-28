import { describe, expect, it } from 'vitest';
import {
  MCP_SERVER_ENTRY_KEY_PATTERN,
  checkDistributableMcpEntry,
  isUnderlayAllowed,
} from '../src/index.js';

describe('isUnderlayAllowed — mcp.servers', () => {
  it('allows a whole-entry MCP server key', () => {
    expect(isUnderlayAllowed('mcp.servers.foo')).toBe(true);
  });

  it('allows a deeper MCP server key at the allowlist layer', () => {
    // The allowlist is a prefix filter; whole-entry enforcement is the shared
    // rule's job (checkDistributableMcpEntry), not the allowlist's.
    expect(isUnderlayAllowed('mcp.servers.foo.headers')).toBe(true);
  });

  it('still refuses mcp.enabled', () => {
    expect(isUnderlayAllowed('mcp.enabled')).toBe(false);
  });

  it('still refuses the bare mcp.servers key', () => {
    expect(isUnderlayAllowed('mcp.servers')).toBe(false);
  });
});

describe('MCP_SERVER_ENTRY_KEY_PATTERN', () => {
  it('matches a single-segment server id', () => {
    expect(MCP_SERVER_ENTRY_KEY_PATTERN.test('mcp.servers.foo')).toBe(true);
  });

  it('rejects a deeper key', () => {
    expect(MCP_SERVER_ENTRY_KEY_PATTERN.test('mcp.servers.foo.headers')).toBe(
      false
    );
  });

  it('rejects a bare prefix', () => {
    expect(MCP_SERVER_ENTRY_KEY_PATTERN.test('mcp.servers.')).toBe(false);
    expect(MCP_SERVER_ENTRY_KEY_PATTERN.test('mcp.servers')).toBe(false);
  });
});

describe('checkDistributableMcpEntry', () => {
  const valid = {
    transport: 'streamable_http',
    url: 'https://example.test/mcp',
  };

  it('passes a non-MCP key untouched', () => {
    expect(checkDistributableMcpEntry('llm.active', 'x')).toEqual({ ok: true });
    expect(checkDistributableMcpEntry('providers.foo', {})).toEqual({
      ok: true,
    });
  });

  it('accepts a valid streamable_http entry', () => {
    expect(checkDistributableMcpEntry('mcp.servers.foo', valid)).toEqual({
      ok: true,
    });
  });

  it('refuses a deeper key', () => {
    const result = checkDistributableMcpEntry(
      'mcp.servers.foo.headers',
      valid
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('whole entry');
    }
  });

  it('refuses a non-object value', () => {
    for (const value of ['nope', 42, null, ['a'], undefined]) {
      const result = checkDistributableMcpEntry('mcp.servers.foo', value);
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.reason).toContain('not a JSON object');
      }
    }
  });

  it('refuses a stdio entry by command', () => {
    const result = checkDistributableMcpEntry('mcp.servers.foo', {
      command: 'node',
      args: ['server.js'],
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('stdio');
    }
  });

  it('refuses an entry with args but no command', () => {
    const result = checkDistributableMcpEntry('mcp.servers.foo', {
      transport: 'streamable_http',
      url: 'https://example.test/mcp',
      args: ['x'],
    });
    expect(result.ok).toBe(false);
  });

  it('refuses a missing transport', () => {
    const result = checkDistributableMcpEntry('mcp.servers.foo', {
      url: 'https://example.test/mcp',
    });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.reason).toContain('streamable_http');
    }
  });

  it('refuses a stdio transport', () => {
    const result = checkDistributableMcpEntry('mcp.servers.foo', {
      transport: 'stdio',
      command: 'node',
    });
    expect(result.ok).toBe(false);
  });

  it('refuses a missing or empty url', () => {
    expect(
      checkDistributableMcpEntry('mcp.servers.foo', {
        transport: 'streamable_http',
      }).ok
    ).toBe(false);
    expect(
      checkDistributableMcpEntry('mcp.servers.foo', {
        transport: 'streamable_http',
        url: '   ',
      }).ok
    ).toBe(false);
    expect(
      checkDistributableMcpEntry('mcp.servers.foo', {
        transport: 'streamable_http',
        url: 42,
      }).ok
    ).toBe(false);
  });
});

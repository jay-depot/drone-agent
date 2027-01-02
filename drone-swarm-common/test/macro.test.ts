import { describe, expect, it } from 'vitest';
import { buildMacroRow } from '../src/macro.js';

const BODY = [
  '#! /deploy Deploy the app',
  '/persona select coder',
  'Deploy $$',
].join('\n');

describe('buildMacroRow', () => {
  it('builds a row from a valid body, deriving description from the #! line', () => {
    const row = buildMacroRow(
      { id: 'deploy', body: BODY },
      { scope: 'local', now: 1000 }
    );

    expect(row).toEqual({
      id: 'deploy',
      description: 'Deploy the app',
      body: BODY,
      scope: 'local',
      createdAt: 1000,
      updatedAt: 1000,
    });
  });

  it('sets coordinator scope', () => {
    const row = buildMacroRow(
      { id: 'deploy', body: BODY },
      { scope: 'coordinator', now: 1 }
    );
    expect(row.scope).toBe('coordinator');
  });

  it('preserves createdAt from an existing row on update', () => {
    const row = buildMacroRow(
      { id: 'deploy', body: BODY },
      { scope: 'local', existing: { createdAt: 42 }, now: 1000 }
    );
    expect(row.createdAt).toBe(42);
    expect(row.updatedAt).toBe(1000);
  });

  it('throws when the id does not match the command in the body', () => {
    expect(() =>
      buildMacroRow({ id: 'wrong', body: BODY }, { scope: 'local' })
    ).toThrow('does not match the command');
  });

  it('throws when the body is not a valid macro', () => {
    expect(() =>
      buildMacroRow({ id: 'x', body: 'not a macro' }, { scope: 'local' })
    ).toThrow('first non-empty line must be');
  });
});

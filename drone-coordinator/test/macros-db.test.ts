import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { setupDb, teardownDb } from './setup.js';
import {
  createMacro,
  getMacro,
  listMacros,
  updateMacro,
  deleteMacro,
} from '../src/db/macros.js';

const validBody = [
  '#! /deploy Deploy the app',
  '/exec pnpm deploy',
  'Confirm the deploy.',
].join('\n');

beforeEach(async () => {
  await setupDb();
});

afterEach(async () => {
  await teardownDb();
});

describe('macros db', () => {
  it('creates a macro with coordinator scope and a derived description', () => {
    const macro = createMacro({ id: 'deploy', body: validBody });
    expect(macro.id).toBe('deploy');
    expect(macro.scope).toBe('coordinator');
    expect(macro.description).toBe('Deploy the app');
    expect(macro.body).toBe(validBody);
    expect(macro.createdAt).toBeGreaterThan(0);
    expect(macro.updatedAt).toBe(macro.createdAt);
  });

  it('throws on an invalid body', () => {
    expect(() =>
      createMacro({ id: 'bad', body: 'no declaration line' })
    ).toThrow();
  });

  it('throws when the id does not match the command in the body', () => {
    expect(() => createMacro({ id: 'other', body: validBody })).toThrow();
  });

  it('throws on a reserved id', () => {
    expect(() =>
      createMacro({ id: 'exit', body: '#! /exit Nope\n/help' })
    ).toThrow(/reserved/);
  });

  it('gets a macro by id', () => {
    createMacro({ id: 'deploy', body: validBody });
    expect(getMacro('deploy')?.id).toBe('deploy');
    expect(getMacro('missing')).toBeUndefined();
  });

  it('lists macros ordered by id', () => {
    createMacro({ id: 'zulu', body: '#! /zulu Z\n/help' });
    createMacro({ id: 'alpha', body: '#! /alpha A\n/help' });
    expect(listMacros().map(m => m.id)).toEqual(['alpha', 'zulu']);
  });

  it('updates the body, re-derives the description, and preserves createdAt', () => {
    const created = createMacro({ id: 'deploy', body: validBody });
    const updatedBody = ['#! /deploy Ship it now', '/exec pnpm ship'].join(
      '\n'
    );
    const updated = updateMacro('deploy', { body: updatedBody });
    expect(updated?.description).toBe('Ship it now');
    expect(updated?.body).toBe(updatedBody);
    expect(updated?.createdAt).toBe(created.createdAt);
    expect(updated?.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
  });

  it('keeps the existing body when the update omits it', () => {
    createMacro({ id: 'deploy', body: validBody });
    const updated = updateMacro('deploy', {});
    expect(updated?.body).toBe(validBody);
    expect(updated?.description).toBe('Deploy the app');
  });

  it('returns undefined when updating an unknown macro', () => {
    expect(updateMacro('missing', { body: validBody })).toBeUndefined();
  });

  it('deletes a macro', () => {
    createMacro({ id: 'deploy', body: validBody });
    expect(deleteMacro('deploy')).toBe(true);
    expect(getMacro('deploy')).toBeUndefined();
    expect(deleteMacro('deploy')).toBe(false);
  });
});

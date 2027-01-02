import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { setupDb, teardownDb } from './setup.js';
import {
  createMacro,
  getMacro,
  listMacros,
  listLocalMacros,
  updateMacro,
  deleteMacro,
  upsertMacroFromCoordinator,
  deleteCoordinatorMacrosNotIn,
} from '../src/db/index.js';

const BODY = (id: string, description = `Macro ${id}`) =>
  `#! /${id} ${description}\n/exec echo ${id}`;

describe('Beacon macro DB module', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('derives the description from the body and stores a local row', () => {
    const macro = createMacro({
      id: 'deploy',
      body: BODY('deploy', 'Ship it'),
    });
    expect(macro.id).toBe('deploy');
    expect(macro.description).toBe('Ship it');
    expect(macro.scope).toBe('local');
    expect(macro.createdAt).toBe(macro.updatedAt);
    expect(getMacro('deploy')?.body).toBe(BODY('deploy', 'Ship it'));
  });

  it('honors an explicit coordinator scope', () => {
    const macro = createMacro(
      { id: 'deploy', body: BODY('deploy') },
      { scope: 'coordinator' }
    );
    expect(macro.scope).toBe('coordinator');
  });

  it('throws when the body is not a valid macro', () => {
    expect(() => createMacro({ id: 'deploy', body: 'not a macro' })).toThrow();
  });

  it('throws when the id does not match the command in the body', () => {
    expect(() => createMacro({ id: 'other', body: BODY('deploy') })).toThrow(
      /does not match/
    );
  });

  it('rejects a reserved id with a clear message', () => {
    expect(() => createMacro({ id: 'exit', body: BODY('exit') })).toThrow(
      /reserved/
    );
  });

  it('lists all macros and only local macros separately', () => {
    createMacro({ id: 'alpha', body: BODY('alpha') });
    createMacro({ id: 'beta', body: BODY('beta') }, { scope: 'coordinator' });
    expect(listMacros().map(m => m.id)).toEqual(['alpha', 'beta']);
    expect(listLocalMacros().map(m => m.id)).toEqual(['alpha']);
  });

  it('re-derives the description and preserves createdAt on update', () => {
    const created = createMacro({
      id: 'deploy',
      body: BODY('deploy', 'First'),
    });
    const updated = updateMacro('deploy', {
      body: BODY('deploy', 'Second'),
    });
    expect(updated?.description).toBe('Second');
    expect(updated?.createdAt).toBe(created.createdAt);
    expect(updated?.updatedAt).toBeGreaterThanOrEqual(created.updatedAt);
  });

  it('keeps the existing body when no body is supplied on update', () => {
    const created = createMacro({ id: 'deploy', body: BODY('deploy') });
    const updated = updateMacro('deploy', {});
    expect(updated?.body).toBe(created.body);
  });

  it('returns undefined when updating an unknown macro', () => {
    expect(updateMacro('missing', {})).toBeUndefined();
  });

  it('throws when an update body is invalid', () => {
    createMacro({ id: 'deploy', body: BODY('deploy') });
    expect(() => updateMacro('deploy', { body: 'garbage' })).toThrow();
  });

  it('deletes a macro and reports whether a row was removed', () => {
    createMacro({ id: 'deploy', body: BODY('deploy') });
    expect(deleteMacro('deploy')).toBe(true);
    expect(getMacro('deploy')).toBeUndefined();
    expect(deleteMacro('deploy')).toBe(false);
  });

  it('upserts a coordinator macro', () => {
    upsertMacroFromCoordinator({
      id: 'remote',
      description: 'Remote',
      body: BODY('remote'),
      scope: 'coordinator',
      createdAt: 1,
      updatedAt: 2,
    });
    const row = getMacro('remote');
    expect(row?.scope).toBe('coordinator');
    expect(row?.description).toBe('Remote');

    upsertMacroFromCoordinator({
      id: 'remote',
      description: 'Remote v2',
      body: BODY('remote'),
      scope: 'coordinator',
      createdAt: 1,
      updatedAt: 3,
    });
    expect(getMacro('remote')?.description).toBe('Remote v2');
  });

  it('reconciles coordinator macros without touching local rows', () => {
    createMacro({ id: 'local', body: BODY('local') });
    upsertMacroFromCoordinator({
      id: 'a',
      description: 'A',
      body: BODY('a'),
      scope: 'coordinator',
      createdAt: 1,
      updatedAt: 1,
    });
    upsertMacroFromCoordinator({
      id: 'b',
      description: 'B',
      body: BODY('b'),
      scope: 'coordinator',
      createdAt: 1,
      updatedAt: 1,
    });

    expect(deleteCoordinatorMacrosNotIn(new Set(['b']))).toBe(1);
    expect(getMacro('a')).toBeUndefined();
    expect(getMacro('b')).toBeDefined();
    expect(getMacro('local')).toBeDefined();
  });

  it('removes every coordinator macro when the reconcile set is empty', () => {
    upsertMacroFromCoordinator({
      id: 'a',
      description: 'A',
      body: BODY('a'),
      scope: 'coordinator',
      createdAt: 1,
      updatedAt: 1,
    });
    createMacro({ id: 'local', body: BODY('local') });

    expect(deleteCoordinatorMacrosNotIn(new Set())).toBe(1);
    expect(getMacro('a')).toBeUndefined();
    expect(getMacro('local')).toBeDefined();
  });
});

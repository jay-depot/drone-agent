import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import { setupDb, teardownDb } from '../setup.js';
import {
  getSessionKey,
  setSessionKey,
  clearSessionKey,
} from '../../src/db/index.js';

describe('node session-key store', () => {
  beforeEach(async () => {
    await setupDb();
  });

  afterEach(async () => {
    await teardownDb();
  });

  it('inserts and reads a session key', () => {
    const previous = setSessionKey('node-1', 'fp-1', 1000);
    expect(previous).toBeUndefined();
    const row = getSessionKey('node-1');
    expect(row).toEqual({
      identityId: 'node-1',
      publicKeyFingerprint: 'fp-1',
      issuedAt: 1000,
      updatedAt: 1000,
    });
  });

  it('upsert returns the previous row', () => {
    setSessionKey('node-1', 'fp-1', 1000);
    const previous = setSessionKey('node-1', 'fp-2', 2000);
    expect(previous?.publicKeyFingerprint).toBe('fp-1');
    expect(getSessionKey('node-1')?.publicKeyFingerprint).toBe('fp-2');
  });

  it('returns undefined for a miss', () => {
    expect(getSessionKey('nope')).toBeUndefined();
  });

  it('clears a session key', () => {
    setSessionKey('node-1', 'fp-1', 1000);
    clearSessionKey('node-1');
    expect(getSessionKey('node-1')).toBeUndefined();
  });
});

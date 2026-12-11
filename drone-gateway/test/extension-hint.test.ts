import { describe, expect, it } from 'vitest';
import {
  composeExtensionHint,
  parseExtensionHint,
} from '../src/extension-hint.js';

describe('extension-hint', () => {
  it('round-trips a conversation id that contains colons', () => {
    const conv = '!OjiGnPdzGUFamKNjVP:antumnos.silverside-iguana.ts.net';
    const hint = composeExtensionHint('drone-gateway', 'matrix-druid', conv);
    expect(hint).toBe(`drone-gateway:matrix-druid:${conv}`);
    expect(parseExtensionHint('drone-gateway', hint)).toEqual({
      ok: true,
      adapterId: 'matrix-druid',
      conversationId: conv,
    });
  });

  it('round-trips a dm conversation id', () => {
    const hint = composeExtensionHint(
      'drone-gateway',
      'matrix-1',
      'dm:@me:server'
    );
    expect(parseExtensionHint('drone-gateway', hint)).toEqual({
      ok: true,
      adapterId: 'matrix-1',
      conversationId: 'dm:@me:server',
    });
  });

  it('reports a foreign hint', () => {
    expect(parseExtensionHint('drone-gateway', 'other-ext:a:conv-1')).toEqual({
      ok: false,
      reason: 'foreign',
    });
  });

  it('reports a malformed hint with no adapter id', () => {
    expect(parseExtensionHint('drone-gateway', 'drone-gateway:conv-1')).toEqual(
      {
        ok: false,
        reason: 'malformed',
      }
    );
  });
});

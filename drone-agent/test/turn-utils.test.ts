import { describe, expect, it } from 'vitest';
import type { DroneSessionTurn } from 'drone-core';
import {
  buildRequestMessages,
  getOldestNonSummaryTurns,
} from '../src/runtime/turn-utils.js';

function makeTurn(content: string, kind?: 'summary'): DroneSessionTurn {
  return {
    id: content,
    messages: [{ role: 'user', content }],
    kind,
  };
}

describe('getOldestNonSummaryTurns', () => {
  it('returns an empty array for count <= 0', () => {
    const turns = [makeTurn('a'), makeTurn('b')];
    expect(getOldestNonSummaryTurns(turns, 0)).toEqual([]);
    expect(getOldestNonSummaryTurns(turns, -3)).toEqual([]);
  });

  it('returns the oldest non-summary turns in chronological order up to count', () => {
    const turns = [makeTurn('a'), makeTurn('b'), makeTurn('c')];
    const dropped = getOldestNonSummaryTurns(turns, 2);
    expect(dropped.map(t => t.id)).toEqual(['a', 'b']);
  });

  it('skips summary turns and continues past them', () => {
    const turns = [
      makeTurn('S', 'summary'),
      makeTurn('a'),
      makeTurn('S2', 'summary'),
      makeTurn('b'),
    ];
    const dropped = getOldestNonSummaryTurns(turns, 2);
    expect(dropped.map(t => t.id)).toEqual(['a', 'b']);
  });

  it('returns fewer than count when there are not enough non-summary turns', () => {
    const turns = [makeTurn('S', 'summary'), makeTurn('a')];
    const dropped = getOldestNonSummaryTurns(turns, 5);
    expect(dropped.map(t => t.id)).toEqual(['a']);
  });

  it('returns an empty array when all turns are summaries', () => {
    const turns = [makeTurn('S1', 'summary'), makeTurn('S2', 'summary')];
    expect(getOldestNonSummaryTurns(turns, 5)).toEqual([]);
  });

  it('does not mutate the input array', () => {
    const turns = [makeTurn('a'), makeTurn('b'), makeTurn('c')];
    const snapshot = turns.map(t => t.id);
    getOldestNonSummaryTurns(turns, 2);
    expect(turns.map(t => t.id)).toEqual(snapshot);
  });
});

describe('buildRequestMessages', () => {
  it('returns messages unchanged when there are no summaries', () => {
    const turns = [makeTurn('a'), makeTurn('b')];
    expect(buildRequestMessages(turns)).toEqual([
      { role: 'user', content: 'a' },
      { role: 'user', content: 'b' },
    ]);
  });

  it('returns a single summary without coalescing when only one exists', () => {
    const turns = [makeTurn('S', 'summary'), makeTurn('a')];
    expect(buildRequestMessages(turns)).toEqual([
      { role: 'user', content: 'S' },
      { role: 'user', content: 'a' },
    ]);
  });

  it('coalesces a leading run of summaries into ONE user message', () => {
    const turns = [
      makeTurn('S1', 'summary'),
      makeTurn('S2', 'summary'),
      makeTurn('S3', 'summary'),
      makeTurn('a'),
    ];
    const messages = buildRequestMessages(turns);
    expect(messages).toHaveLength(2);
    expect(messages[0]).toEqual({
      role: 'user',
      content: 'S1\n\nS2\n\nS3',
    });
    expect(messages[1]).toEqual({ role: 'user', content: 'a' });
  });

  it('coalesces only the LEADING run, leaving later summaries in place', () => {
    // A summary can only ever be at the head in practice, but the helper must
    // not silently reorder if one appears later.
    const turns = [
      makeTurn('S1', 'summary'),
      makeTurn('S2', 'summary'),
      makeTurn('a'),
      makeTurn('S3', 'summary'),
    ];
    const messages = buildRequestMessages(turns);
    expect(messages.map(m => m.content)).toEqual(['S1\n\nS2', 'a', 'S3']);
  });

  it('drops empty summary content rather than emitting a blank leading message', () => {
    const empty: DroneSessionTurn = {
      id: 'e',
      messages: [{ role: 'user', content: '' }],
      kind: 'summary',
    };
    const turns = [empty, makeTurn('S2', 'summary'), makeTurn('a')];
    const messages = buildRequestMessages(turns);
    expect(messages[0]).toEqual({ role: 'user', content: 'S2' });
    expect(messages).toHaveLength(2);
  });

  it('does not mutate the input array', () => {
    const turns = [
      makeTurn('S1', 'summary'),
      makeTurn('S2', 'summary'),
      makeTurn('a'),
    ];
    const snapshot = turns.map(t => t.id);
    buildRequestMessages(turns);
    expect(turns.map(t => t.id)).toEqual(snapshot);
  });
});

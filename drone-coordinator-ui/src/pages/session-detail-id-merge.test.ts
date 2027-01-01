import { describe, expect, it } from 'vitest';
import { appendWsEvent } from './session-detail';
import type { SwarmEvent, WsEventMessage } from '@/lib/types';

const REST_EVENT: SwarmEvent = {
  id: 'row-1',
  sessionId: 's1',
  correlationId: null,
  type: 'session.created',
  payload: '{}',
  metadata: null,
  createdAt: 1,
};

function wsEvent(id: string, eventType = 'session.created'): WsEventMessage {
  return { type: 'event', id, sessionId: 's1', eventType, payload: { a: 1 } };
}

describe('appendWsEvent id-merge', () => {
  it('appends a WS event whose id is unseen', () => {
    const next = appendWsEvent([REST_EVENT], wsEvent('ws-new'));

    expect(next).toHaveLength(2);
    expect(next[1]!.id).toBe('ws-new');
  });

  it('does not duplicate a WS event whose id is already present', () => {
    const next = appendWsEvent([REST_EVENT], wsEvent('row-1'));

    expect(next).toHaveLength(1);
    expect(next[0]!.id).toBe('row-1');
  });

  it('returns the same array reference when the id is already present', () => {
    const prev = [REST_EVENT];
    const next = appendWsEvent(prev, wsEvent('row-1'));

    expect(next).toBe(prev);
  });

  it('keeps the WS event id on the appended raw event', () => {
    const next = appendWsEvent([], wsEvent('row-9', 'session.ended'));

    expect(next[0]!.id).toBe('row-9');
    expect(next[0]!.type).toBe('session.ended');
    expect(next[0]!.sessionId).toBe('s1');
  });

  it('appends both events when two WS events carry distinct ids', () => {
    const first = appendWsEvent([], wsEvent('a'));
    const second = appendWsEvent(first, wsEvent('b'));

    expect(second.map(e => e.id)).toEqual(['a', 'b']);
  });

  it('serializes a non-string payload the same way the old handler did', () => {
    const next = appendWsEvent([], wsEvent('c'));
    expect(next[0]!.payload).toBe(JSON.stringify({ a: 1 }));
  });
});

import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import type { WebSocket } from '@fastify/websocket';
import {
  addSubscriber,
  removeSubscriber,
  publishEvent,
  publishMutationEvent,
  subscribeToSession,
} from '../src/ws-pubsub.js';

function captureSubscriber(sessionId?: string) {
  const sent: string[] = [];
  const ws = { send: (msg: string) => sent.push(msg) } as unknown as WebSocket;
  const sub = addSubscriber(ws);
  if (sessionId) subscribeToSession(sub, sessionId);
  return { sent, sub };
}

function lastMessage(sent: string[]): Record<string, unknown> {
  return JSON.parse(sent[sent.length - 1]!) as Record<string, unknown>;
}

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

describe('publishEvent event id', () => {
  let captured: ReturnType<typeof captureSubscriber>;

  beforeEach(() => {
    captured = captureSubscriber('s1');
  });

  afterEach(() => {
    removeSubscriber(captured.sub);
  });

  it('uses the caller-supplied row id when one is given', () => {
    publishEvent({
      id: 'row-42',
      sessionId: 's1',
      eventType: 'session.created',
      payload: { a: 1 },
    });

    expect(lastMessage(captured.sent).id).toBe('row-42');
  });

  it('generates a uuid for a transient event with no id', () => {
    publishEvent({ sessionId: 's1', eventType: 'extension.bundle' });

    const id = lastMessage(captured.sent).id;
    expect(typeof id).toBe('string');
    expect(UUID_RE.test(id as string)).toBe(true);
  });

  it('gives two transient events distinct ids', () => {
    publishEvent({ sessionId: 's1', eventType: 'extension.bundle' });
    publishEvent({ sessionId: 's1', eventType: 'extension.bundle' });

    expect(lastMessage(captured.sent).id).not.toBe(
      JSON.parse(captured.sent[0]!).id
    );
  });

  it('threads a supplied id through publishMutationEvent', () => {
    publishMutationEvent({
      id: 'row-7',
      sessionId: 's1',
      eventType: 'wiki.updated',
    });

    expect(lastMessage(captured.sent).id).toBe('row-7');
  });

  it('still generates an id through publishMutationEvent with no id', () => {
    publishMutationEvent({ sessionId: 's1', eventType: 'wiki.updated' });

    const id = lastMessage(captured.sent).id;
    expect(UUID_RE.test(id as string)).toBe(true);
  });

  it('keeps the existing payload fields alongside the id', () => {
    publishEvent({
      id: 'row-1',
      sessionId: 's1',
      eventType: 'session.ended',
      payload: { reason: 'done' },
    });

    const msg = lastMessage(captured.sent);
    expect(msg.type).toBe('event');
    expect(msg.sessionId).toBe('s1');
    expect(msg.eventType).toBe('session.ended');
    expect(msg.payload).toEqual({ reason: 'done' });
  });

  it('does not send to a subscriber of a different session', () => {
    const other = captureSubscriber('s2');
    publishEvent({ sessionId: 's1', eventType: 'session.created' });

    expect(other.sent).toHaveLength(0);
    removeSubscriber(other.sub);
  });
});

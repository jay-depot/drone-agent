import { describe, expect, it, beforeEach, vi } from 'vitest';

const published: Array<{ eventType: string; payload?: unknown }> = [];

vi.mock('../src/ws-pubsub.js', () => ({
  publishMutationEvent: vi.fn((event: { eventType: string }) => {
    published.push(event);
  }),
}));

vi.mock('../src/beacon-ws.js', () => ({
  isBeaconConnected: vi.fn(() => false),
}));

vi.mock('../src/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const { reportSessionKeyReplacement, resetSessionDisplacementState } =
  await import('../src/session-displacement.js');

beforeEach(() => {
  published.length = 0;
  resetSessionDisplacementState();
});

describe('reportSessionKeyReplacement', () => {
  it('publishes a node.sessionKeyDisplaced event when the previous key is live', () => {
    reportSessionKeyReplacement('node-1', true);
    expect(published).toHaveLength(1);
    expect(published[0].eventType).toBe('node.sessionKeyDisplaced');
    expect(published[0].payload).toMatchObject({
      identityId: 'node-1',
      hadLiveConnection: true,
    });
  });

  it('stays silent on a clean restart (no live connection, one replacement)', () => {
    reportSessionKeyReplacement('node-1', false);
    expect(published).toHaveLength(0);
  });

  it('fires the rate backstop: two clean replacements within the window', () => {
    reportSessionKeyReplacement('node-1', false);
    expect(published).toHaveLength(0);
    reportSessionKeyReplacement('node-1', false);
    expect(published).toHaveLength(1);
    expect(published[0].payload).toMatchObject({ rateExceeded: true });
  });

  it('tracks the rate window per identity', () => {
    reportSessionKeyReplacement('node-1', false);
    reportSessionKeyReplacement('node-2', false);
    // Each identity has one replacement: neither exceeds the threshold.
    expect(published).toHaveLength(0);
    reportSessionKeyReplacement('node-1', false);
    expect(published).toHaveLength(1);
    expect(published[0].payload).toMatchObject({ identityId: 'node-1' });
  });
});

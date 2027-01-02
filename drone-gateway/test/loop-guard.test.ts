import { describe, expect, it, vi, afterEach } from 'vitest';
import {
  LoopGuard,
  DEFAULT_MAX_CONSECUTIVE_BOT_TURNS,
} from '../src/loop-guard.js';
import { logger } from '../src/logger.js';

function makeGuard(
  overrides: Partial<{
    enabled: boolean;
    maxConsecutiveBotTurns: number;
    botIds: Iterable<string>;
  }> = {}
): LoopGuard {
  return new LoopGuard({
    enabled: overrides.enabled ?? true,
    maxConsecutiveBotTurns:
      overrides.maxConsecutiveBotTurns ?? DEFAULT_MAX_CONSECUTIVE_BOT_TURNS,
    botIds: new Set(overrides.botIds ?? ['@botA:server']),
  });
}

describe('LoopGuard', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('allows K consecutive bot turns and drops the (K+1)th', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 4 });
    const drops = [1, 2, 3, 4, 5].map(() =>
      guard.shouldDrop('a', 'c', '@botA:server')
    );
    expect(drops).toEqual([false, false, false, false, true]);
  });

  it('drops every bot turn past the budget', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 2 });
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(true);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(true);
  });

  it('resets the counter on a human message', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 4 });
    for (let i = 0; i < 4; i++) {
      expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    }
    expect(guard.shouldDrop('a', 'c', '@human:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(true);
  });

  it('never counts a missing sender', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 1 });
    expect(guard.shouldDrop('a', 'c', undefined)).toBe(false);
    expect(guard.shouldDrop('a', 'c', undefined)).toBe(false);
    expect(guard.shouldDrop('a', 'c', undefined)).toBe(false);
  });

  it('never counts an unknown sender', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 1 });
    expect(guard.shouldDrop('a', 'c', '@stranger:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@stranger:server')).toBe(false);
  });

  it('treats a missing sender as a reset', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 2 });
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', undefined)).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(true);
  });

  it('keys the counter per conversation', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 2 });
    expect(guard.shouldDrop('a', 'c1', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c1', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c2', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c1', '@botA:server')).toBe(true);
    expect(guard.shouldDrop('a', 'c2', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c2', '@botA:server')).toBe(true);
  });

  it('keys the counter per adapter', () => {
    const guard = makeGuard({ maxConsecutiveBotTurns: 2 });
    expect(guard.shouldDrop('a1', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a1', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a2', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a1', 'c', '@botA:server')).toBe(true);
    expect(guard.shouldDrop('a2', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a2', 'c', '@botA:server')).toBe(true);
  });

  it('counts different bot ids against the same surface', () => {
    const guard = makeGuard({
      maxConsecutiveBotTurns: 2,
      botIds: ['@botA:server', '@botB:server'],
    });
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botB:server')).toBe(false);
    expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(true);
  });

  it('is inert when disabled', () => {
    const guard = makeGuard({ enabled: false, maxConsecutiveBotTurns: 1 });
    for (let i = 0; i < 10; i++) {
      expect(guard.shouldDrop('a', 'c', '@botA:server')).toBe(false);
    }
  });

  it('logs exactly once, on the first trip', () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => logger);
    const guard = makeGuard({ maxConsecutiveBotTurns: 2 });
    guard.shouldDrop('a', 'c', '@botA:server');
    guard.shouldDrop('a', 'c', '@botA:server');
    guard.shouldDrop('a', 'c', '@botA:server');
    guard.shouldDrop('a', 'c', '@botA:server');
    guard.shouldDrop('a', 'c', '@botA:server');
    const trips = warn.mock.calls.filter(call =>
      String(call[1]).includes('breaker tripped')
    );
    expect(trips).toHaveLength(1);
  });
});

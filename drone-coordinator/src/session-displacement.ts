import { publishMutationEvent } from './ws-pubsub.js';
import { logger } from './logger.js';

const RATE_WINDOW_MS = 60_000;
const RATE_THRESHOLD = 2;

const recent = new Map<string, number[]>();

/**
 * Classify a session-key replacement (ADR 333). Loud when the previous key
 * still has a live connection (a concurrent claim — the owner and a rogue
 * hold keys at the same time), or when replacements exceed the rate threshold
 * within a short window (a takeover timed to a reconnect gap). A clean
 * restart logs at info and publishes nothing.
 */
export function reportSessionKeyReplacement(
  identityId: string,
  hadLiveConnection: boolean
): void {
  const now = Date.now();
  const stamps = (recent.get(identityId) ?? []).filter(
    t => now - t < RATE_WINDOW_MS
  );
  stamps.push(now);
  recent.set(identityId, stamps);

  const rateExceeded = stamps.length >= RATE_THRESHOLD;
  if (!hadLiveConnection && !rateExceeded) {
    logger.info(`Session key replaced for ${identityId} (clean restart)`);
    return;
  }
  logger.warn(
    `SESSION KEY DISPLACED for ${identityId}: ` +
      `${hadLiveConnection ? 'previous key still connected' : 'rapid replacement'}`
  );
  publishMutationEvent({
    sessionId: identityId,
    eventType: 'node.sessionKeyDisplaced',
    payload: { identityId, hadLiveConnection, rateExceeded },
  });
}

/** For tests: clear the rate-window state. */
export function resetSessionDisplacementState(): void {
  recent.clear();
}

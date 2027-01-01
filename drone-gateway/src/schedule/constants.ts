/** How often a schedule-enabled surface polls for due wake-ups. Not configurable in v1. */
export const DEFAULT_WAKEUP_TICK_MS = 15_000;

/** A wake turn that throws is retried; the row is dropped after this many attempts. */
export const MAX_WAKEUP_ATTEMPTS = 3;

/** Bound on the first-turn readiness wait: how long to wait for the session registry. */
export const SCHEDULE_READY_TIMEOUT_MS = 5_000;

/** Poll interval for the first-turn readiness wait. */
export const SCHEDULE_READY_POLL_MS = 250;

/**
 * Backoff delays for a re-attempted tools injection, in milliseconds, in
 * order. The retry budget is the length of this list: the first injection is
 * attempt 1 and takes no delay, and each entry is one later attempt. A cold
 * agent can miss the ack window at spawn, so one miss must not leave the
 * session unschedulable for its whole life.
 */
export const INJECT_RETRY_DELAYS_MS = [250, 500, 1000, 2000] as const;

/** Injection id for the schedule guidance fragment. */
export const SCHEDULE_GUIDANCE_INJECTION_ID = 'schedule-guidance';

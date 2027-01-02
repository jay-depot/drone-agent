import { logger as defaultLogger } from './logger.js';

/** First retry delay after a failed registration attempt. Doubles per attempt. */
export const REGISTER_RETRY_BASE_MS = 5_000;
/** Ceiling for the registration retry backoff. */
export const REGISTER_RETRY_MAX_MS = 300_000;
/** How often the approval status is polled. */
export const APPROVAL_POLL_INTERVAL_MS = 30_000;
/** How often the operator is reminded that approval is still pending. */
export const PENDING_REMINDER_INTERVAL_MS = 60_000;

type BeaconStatus = 'pending' | 'approved' | 'rejected';

interface Logger {
  info(msg: string): void;
  warn(msg: string): void;
  error(msg: string): void;
}

export interface BeaconRegistrationOptions {
  /** One registration attempt. Rejects on transport error or a non-2xx reply. */
  registerBeacon: () => Promise<{ status: BeaconStatus }>;
  /** Read the coordinator's approval status for this beacon. */
  pollForApproval: () => Promise<{ status: BeaconStatus }>;
  /** Re-announce the pinned coordinator fingerprint (throttled by the caller). */
  announceFingerprint?: () => void;
  /** Record the beacon's approval state. */
  setApproved: (approved: boolean) => void;
  /** True once the coordinator certificate is pinned. Affects only the message. */
  isTrusted?: () => boolean;
  logger?: Logger;
  registerRetryBaseMs?: number;
  registerRetryMaxMs?: number;
  pollIntervalMs?: number;
  reminderIntervalMs?: number;
}

export interface BeaconRegistration {
  /** Run the first attempt now, then keep retrying until it succeeds. */
  start(): void;
  stop(): void;
  /** True once a registration attempt has succeeded. */
  hasRegistered(): boolean;
}

/**
 * Drive a beacon's registration and approval handshake (ADR 333 D6).
 *
 * Registration is retried with exponential backoff instead of being a one-shot
 * attempt, and approval polling starts regardless of whether registration
 * succeeded. The two are independent because they answer different questions:
 * registration reports this beacon's coordinates, while the poll reads the
 * coordinator's approval record. Coupling them (the previous behaviour) made a
 * single failed registration permanent for the process lifetime — the beacon
 * neither retried nor polled, so it could never learn it had been approved.
 */
export function startBeaconRegistration(
  opts: BeaconRegistrationOptions
): BeaconRegistration {
  const logger = opts.logger ?? defaultLogger;
  const baseMs = opts.registerRetryBaseMs ?? REGISTER_RETRY_BASE_MS;
  const maxMs = opts.registerRetryMaxMs ?? REGISTER_RETRY_MAX_MS;
  const pollMs = opts.pollIntervalMs ?? APPROVAL_POLL_INTERVAL_MS;
  const reminderMs = opts.reminderIntervalMs ?? PENDING_REMINDER_INTERVAL_MS;

  let registered = false;
  let stopped = false;
  let attempts = 0;
  let retryTimer: NodeJS.Timeout | undefined;
  let pollTimer: NodeJS.Timeout | undefined;
  let reminderTimer: NodeJS.Timeout | undefined;

  function clearReminder(): void {
    if (reminderTimer) {
      clearInterval(reminderTimer);
      reminderTimer = undefined;
    }
  }

  function stopPolling(): void {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = undefined;
    }
    clearReminder();
  }

  function stopImpl(): void {
    stopped = true;
    if (retryTimer) {
      clearTimeout(retryTimer);
      retryTimer = undefined;
    }
    stopPolling();
  }

  function onApproved(message: string): void {
    logger.info(message);
    opts.setApproved(true);
    stopPolling();
  }

  function onRejected(): void {
    logger.error('Beacon rejected by coordinator');
    opts.setApproved(false);
    stopPolling();
    stopImpl();
  }

  function scheduleRetry(): void {
    if (stopped || retryTimer) return;
    const delay = Math.min(baseMs * 2 ** attempts, maxMs);
    attempts++;
    retryTimer = setTimeout(() => {
      retryTimer = undefined;
      void attempt();
    }, delay);
    retryTimer.unref?.();
  }

  function logPending(): void {
    logger.info('Beacon pending approval.');
    if (opts.isTrusted?.()) {
      logger.info(
        'The beacon has confirmed the coordinator fingerprint — Approve is now enabled in the coordinator web UI.'
      );
    } else {
      logger.info(
        'The beacon has not yet confirmed the coordinator fingerprint; the coordinator cannot approve it until it does.'
      );
    }
    logger.info(
      'Approve via the coordinator web UI (beacon detail page) or: drone-coordinator --approve-beacon <id>'
    );
  }

  function startReminder(): void {
    if (reminderTimer || stopped) return;
    reminderTimer = setInterval(() => {
      logger.info(
        '[REMINDER] Beacon still pending approval. Approve via the coordinator web UI (beacon detail page) or: drone-coordinator --approve-beacon <id>'
      );
    }, reminderMs);
    reminderTimer.unref?.();
  }

  async function attempt(): Promise<void> {
    if (stopped || registered) return;
    try {
      const result = await opts.registerBeacon();
      registered = true;
      attempts = 0;
      if (result.status === 'approved') {
        onApproved('Beacon registered and approved');
      } else if (result.status === 'rejected') {
        onRejected();
      } else {
        logPending();
        startReminder();
      }
    } catch (err) {
      logger.warn(
        `Failed to register with coordinator: ${err}. Retrying with backoff.`
      );
      scheduleRetry();
    }
  }

  async function poll(): Promise<void> {
    if (stopped) return;
    try {
      opts.announceFingerprint?.();
      const status = await opts.pollForApproval();
      if (status.status === 'approved') {
        onApproved('Beacon approved!');
      } else if (status.status === 'rejected') {
        onRejected();
      }
    } catch (err) {
      logger.warn(`Polling error: ${err}`);
    }
  }

  function startPolling(): void {
    if (pollTimer || stopped) return;
    pollTimer = setInterval(() => void poll(), pollMs);
    pollTimer.unref?.();
  }

  return {
    hasRegistered: () => registered,
    start(): void {
      void attempt();
      startPolling();
      void poll();
    },
    stop(): void {
      stopped = true;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      stopPolling();
    },
  };
}

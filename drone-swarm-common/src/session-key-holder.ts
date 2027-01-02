import crypto from 'node:crypto';
import { issueSessionKey } from './session-key.js';
import type { SwarmNodeIdentity } from './identity.js';
import { logger } from './logger.js';

const MIN_RENEWAL_DELAY_MS = 60_000;
const MAX_RENEWAL_DELAY_MS = 3_600_000;

export interface SessionKeyHolderOptions {
  nodeId: string;
  identity: SwarmNodeIdentity;
  /**
   * Ask the coordinator to sign a session CSR (ADR 333). Returns undefined
   * when the node is not approved or the coordinator is unreachable; the
   * holder fails softly and retries on the renewal timer.
   */
  issue: (
    csrPem: string,
    sig: string,
    timestamp: number
  ) => Promise<{ certPem: string; notAfter: number } | undefined>;
  /** Invoked after a successful reissue triggered by a 401 (displacement). */
  onDisplaced?: (info: { identityId: string }) => void;
}

export interface SessionKeyHolder {
  /**
   * The mutable session-key pair presented on every dial (ADR 333 D2). The
   * pinned fetch and the reverse-channel WebSocket read this object per
   * request, so a reissue mutates it in place with no re-wiring. It is empty
   * (`certPem`/`keyPem` = '') until the first issuance lands.
   */
  current: { certPem: string; keyPem: string };
  /** True once a session key has been issued. */
  hasKey(): boolean;
  /** Issue one session key (blocking), then hold it and start the timer. */
  start(): Promise<void>;
  stop(): void;
  /** Force a reissue (used on a 401). Fires `onDisplaced` on success. */
  reissue(): Promise<void>;
  onDisplaced?: (info: { identityId: string }) => void;
}

/**
 * Hold a node's RAM-only session key (ADR 333). The key is minted at startup
 * and reissued on a renewal timer (cert lifetime / 4). A 401 from any
 * coordinator call triggers `reissue()`, which fires `onDisplaced` so the node
 * can surface the displacement. The key never touches the disk.
 */
export function createSessionKeyHolder(
  opts: SessionKeyHolderOptions
): SessionKeyHolder {
  const presentation: { certPem: string; keyPem: string } = {
    certPem: '',
    keyPem: '',
  };
  let haveKey = false;
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let inFlight: Promise<void> | undefined;

  const holder: SessionKeyHolder = {
    current: presentation,
    hasKey: () => haveKey,
    onDisplaced: opts.onDisplaced,
    start,
    stop,
    reissue,
  };

  function nextDelayMs(): number {
    if (!haveKey) return MIN_RENEWAL_DELAY_MS;
    try {
      const x509 = new crypto.X509Certificate(presentation.certPem);
      const span = x509.validToDate.getTime() - x509.validFromDate.getTime();
      return Math.min(
        Math.max(span / 4, MIN_RENEWAL_DELAY_MS),
        MAX_RENEWAL_DELAY_MS
      );
    } catch {
      return MIN_RENEWAL_DELAY_MS;
    }
  }

  async function doIssue(): Promise<boolean> {
    const key = await issueSessionKey({
      nodeId: opts.nodeId,
      identity: opts.identity,
      issue: opts.issue,
    });
    if (!key) return false;
    presentation.certPem = key.certPem;
    presentation.keyPem = key.keyPem;
    haveKey = true;
    return true;
  }

  function schedule(): void {
    if (stopped) return;
    timer = setTimeout(() => {
      void runAndSchedule();
    }, nextDelayMs());
    timer.unref?.();
  }

  async function runAndSchedule(): Promise<void> {
    if (stopped) return;
    try {
      await doIssue();
    } catch (err) {
      logger.warn(`Session-key renewal failed: ${err}`);
    }
    schedule();
  }

  async function start(): Promise<void> {
    stopped = false;
    try {
      const ok = await doIssue();
      if (!ok) {
        logger.warn(
          'Session-key issuance unavailable (node pending approval or coordinator unreachable); retrying on the renewal timer'
        );
      }
    } catch (err) {
      logger.warn(`Session-key issuance failed: ${err}`);
    }
    schedule();
  }

  function stop(): void {
    stopped = true;
    if (timer) {
      clearTimeout(timer);
      timer = undefined;
    }
  }

  function reissue(): Promise<void> {
    if (inFlight) return inFlight;
    inFlight = (async () => {
      try {
        const ok = await doIssue();
        if (ok) {
          logger.warn(
            'Session key reissued after a 401 (key was displaced or expired)'
          );
          holder.onDisplaced?.({ identityId: opts.nodeId });
        } else {
          logger.warn(
            'Session-key reissue after a 401 is unavailable; retrying on the renewal timer'
          );
        }
      } catch (err) {
        logger.warn(`Session-key reissue after a 401 failed: ${err}`);
      } finally {
        inFlight = undefined;
      }
    })();
    return inFlight;
  }

  return holder;
}

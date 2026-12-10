import crypto from 'node:crypto';
import { loadOrIssueClientCert, type ClientCert } from './client-cert.js';
import type { SwarmNodeIdentity } from './identity.js';
import { logger } from './logger.js';

const RETRY_DELAY_MS = 60_000;
const MAX_RENEWAL_DELAY_MS = 3_600_000;

export interface ClientCertEnrollmentOptions {
  configDir: string;
  nodeId: string;
  identity: SwarmNodeIdentity;
  /**
   * Ask the coordinator to sign a CSR for this node (ADR 317). Returning
   * undefined means not-approved or unreachable; the run fails softly and
   * retries on the timer.
   */
  issue: (
    csrPem: string
  ) => Promise<{ certPem: string; notAfter: number } | undefined>;
  /**
   * Mutable holder presented as the mTLS client certificate. Seeded with the
   * legacy RSA pair; mutated in place as CA certs are enrolled and renewed,
   * so per-request readers (pinned fetch, WS reconnect) pick up the new cert
   * with no re-wiring.
   */
  holder: { certPem: string; keyPem: string };
  /** Called whenever a new cert is installed into the holder. */
  onEnrolled?: (cert: ClientCert) => void;
  /** Failure reporter passed through to {@link loadOrIssueClientCert}. */
  reportIssueFailure?: (message: string) => void;
}

export interface ClientCertEnrollment {
  /** Run one enrollment/renewal pass. True when a cert is held afterwards. */
  runOnce(): Promise<boolean>;
  /** Delay until the next pass: 60 s while unenrolled, else min(span/4, 1 h). */
  nextDelayMs(): number;
  start(initialDelayMs?: number): void;
  stop(): void;
}

/**
 * Keep a node's CA-issued client certificate current (ADR 317, D12). Used by
 * the beacon and by extension nodes; created only when the coordinator link
 * is HTTPS — on plain HTTP there is nothing to present a client certificate
 * to, so enrollment is skipped entirely (fail-soft) and retried on the next
 * startup.
 */
export function createClientCertEnrollment(
  opts: ClientCertEnrollmentOptions
): ClientCertEnrollment {
  let timer: NodeJS.Timeout | undefined;
  let stopped = false;
  let currentCert: ClientCert | undefined;

  async function runOnce(): Promise<boolean> {
    const cert = await loadOrIssueClientCert({
      configDir: opts.configDir,
      nodeId: opts.nodeId,
      identity: opts.identity,
      reportIssueFailure: opts.reportIssueFailure,
      issue: async csrPem => {
        const issued = await opts.issue(csrPem);
        if (!issued) {
          throw new Error('issuance unavailable (pending or unreachable)');
        }
        return issued;
      },
    });
    if (!cert) {
      return false;
    }
    if (cert.certPem !== currentCert?.certPem) {
      currentCert = cert;
      opts.holder.certPem = cert.certPem;
      opts.holder.keyPem = cert.keyPem;
      logger.info('Client certificate installed (CA-issued)');
      opts.onEnrolled?.(cert);
    }
    return true;
  }

  function nextDelayMs(): number {
    if (!currentCert) {
      return RETRY_DELAY_MS;
    }
    try {
      const x509 = new crypto.X509Certificate(currentCert.certPem);
      const span = x509.validToDate.getTime() - x509.validFromDate.getTime();
      return Math.min(span / 4, MAX_RENEWAL_DELAY_MS);
    } catch {
      return RETRY_DELAY_MS;
    }
  }

  async function runAndSchedule(): Promise<void> {
    if (stopped) {
      return;
    }
    try {
      await runOnce();
    } catch (err) {
      logger.warn(`Client-cert enrollment pass failed: ${err}`);
    }
    if (!stopped) {
      timer = setTimeout(() => {
        void runAndSchedule();
      }, nextDelayMs());
      timer.unref();
    }
  }

  return {
    runOnce,
    nextDelayMs,
    start(initialDelayMs = RETRY_DELAY_MS) {
      stopped = false;
      timer = setTimeout(() => {
        void runAndSchedule();
      }, initialDelayMs);
      timer.unref();
    },
    stop() {
      stopped = true;
      if (timer) {
        clearTimeout(timer);
        timer = undefined;
      }
    },
  };
}

import fs from 'fs';
import path from 'path';
import os from 'os';
import { loadCoordinatorTrust, saveCoordinatorTrust } from 'drone-swarm-common';
import { logger } from './logger.js';

const DEFAULT_COORDINATOR_CONFIG_DIR = path.join(
  os.homedir(),
  '.drone-coordinator'
);

let coordinatorCertPem: string | undefined;
let beaconApproved = false;

function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

/**
 * Resolve the coordinator's pinned certificate PEM.
 *
 * Sources, in order:
 *  1. the shared `coordinator-trust.json` (written by a pre-approval token
 *     redemption or by a previous loopback read);
 *  2. the loopback coordinator's `coordinator-cert.pem`, read directly when the
 *     coordinator runs on this host, then persisted for later startups.
 *
 * The pinned PEM is the `ca` value that validates the self-signed coordinator
 * certificate. When neither source yields one and the coordinator link uses
 * HTTPS, the operator must supply a pre-approval token.
 */
export async function initCoordinatorTrust(opts: {
  configDir: string;
  coordinatorUrl: string;
  coordinatorHost?: string;
  coordinatorCertDir?: string;
}): Promise<void> {
  const stored = await loadCoordinatorTrust(opts.configDir);
  if (stored?.tlsCertPem) {
    coordinatorCertPem = stored.tlsCertPem;
    logger.info('Pinned coordinator certificate loaded from trust file');
    return;
  }

  if (opts.coordinatorHost && isLoopbackHost(opts.coordinatorHost)) {
    const certDir = opts.coordinatorCertDir ?? DEFAULT_COORDINATOR_CONFIG_DIR;
    const certPath = path.join(certDir, 'coordinator-cert.pem');
    if (fs.existsSync(certPath)) {
      const pem = fs.readFileSync(certPath, 'utf-8');
      coordinatorCertPem = pem;
      await saveCoordinatorTrust(opts.configDir, {
        coordinatorUrl: opts.coordinatorUrl,
        tlsCertPem: pem,
      });
      logger.info(`Pinned loopback coordinator certificate from ${certPath}`);
      return;
    }
  }
}

/**
 * The pinned coordinator certificate PEM, or undefined when none has been
 * resolved yet.
 */
export function getCoordinatorCertPem(): string | undefined {
  return coordinatorCertPem;
}

/**
 * True when a pinned coordinator certificate is available. The coordinator's
 * identity is established by this pinned certificate.
 */
export function isCoordinatorTrusted(): boolean {
  return coordinatorCertPem !== undefined;
}

/**
 * Record that the coordinator has approved this beacon. Swarm sync is gated
 * on both this and the pinned certificate being present.
 */
export function setBeaconApproved(approved: boolean): void {
  beaconApproved = approved;
}

/**
 * True when the coordinator has approved this beacon.
 */
export function isBeaconApproved(): boolean {
  return beaconApproved;
}

/**
 * True when both sides of the trust gate are satisfied: a pinned coordinator
 * certificate is present AND the coordinator has approved this beacon.
 */
export function isSwarmReady(): boolean {
  return coordinatorCertPem !== undefined && beaconApproved;
}

/**
 * Reset all in-memory trust state. Primarily for tests.
 */
export function resetCoordinatorTrust(): void {
  coordinatorCertPem = undefined;
  beaconApproved = false;
}

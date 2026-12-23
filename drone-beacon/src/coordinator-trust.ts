import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  loadCoordinatorTrust,
  saveCoordinatorTrust,
  isLocalAddress,
} from 'drone-swarm-common';
import { logger } from './logger.js';

const DEFAULT_COORDINATOR_CONFIG_DIR = path.join(
  os.homedir(),
  '.drone-coordinator'
);

let coordinatorCertPem: string | undefined;
let beaconApproved = false;

/**
 * Resolve the coordinator's pinned certificate PEM.
 *
 * Sources, in order:
 *  1. the shared `coordinator-trust.json` (written by a pre-approval token
 *     redemption or by a previous local read);
 *  2. the local coordinator's `coordinator-cert.pem`, read directly when the
 *     coordinator runs on this host, then persisted for later startups.
 *
 * The pinned PEM is the `ca` value that validates the self-signed coordinator
 * certificate. When neither source yields one and the coordinator link uses
 * HTTPS, the operator must supply a pre-approval token.
 *
 * The host gate is an IP-literal check (`isLocalAddress`): a `coordinatorHost`
 * that is a hostname (not an IP) does not match, so its certificate is not
 * read from disk.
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

  if (opts.coordinatorHost && isLocalAddress(opts.coordinatorHost)) {
    const certDir = opts.coordinatorCertDir ?? DEFAULT_COORDINATOR_CONFIG_DIR;
    const certPath = path.join(certDir, 'coordinator-cert.pem');
    if (fs.existsSync(certPath)) {
      const pem = fs.readFileSync(certPath, 'utf-8');
      coordinatorCertPem = pem;
      await saveCoordinatorTrust(opts.configDir, {
        coordinatorUrl: opts.coordinatorUrl,
        tlsCertPem: pem,
      });
      logger.info(`Pinned local coordinator certificate from ${certPath}`);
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
 * Build the `setApproved` callback handed to the registration driver.
 *
 * Approving is what OPENS the sync gate, but on its own it does not make the
 * swarm data appear: the periodic pull is the only other caller, so the first
 * config/secret overlay would otherwise wait a full sync interval. The boot
 * sync cannot cover the gap either — it runs before the registration
 * handshake finishes and is routinely gated off a few milliseconds before
 * approval lands. Any agent spawned in that window therefore runs with no
 * swarm config at all (notably no provider credentials).
 *
 * So: pull on the pending -> approved EDGE, once. Repeated `true` deliveries
 * (approval is also re-asserted by the poller) and rejections must not re-pull,
 * which is why this is edge-triggered rather than truthy-triggered.
 */
export function createApprovalHandler(opts: {
  setApproved: (approved: boolean) => void;
  isApproved: () => boolean;
  onApproved?: () => void;
}): (approved: boolean) => void {
  return (approved: boolean) => {
    const wasApproved = opts.isApproved();
    opts.setApproved(approved);
    if (approved && !wasApproved) {
      opts.onApproved?.();
    }
  };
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

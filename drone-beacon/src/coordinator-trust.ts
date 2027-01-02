import fs from 'fs';
import path from 'path';
import os from 'os';
import {
  loadCoordinatorTrust,
  saveCoordinatorTrust,
  isLocalAddress,
  loadOrCreateIdentity,
  resolveBeaconId,
  loadOrCreateTlsIdentity,
  type SwarmNodeIdentity,
  type TlsIdentity,
} from 'drone-swarm-common';
import { logger } from './logger.js';

const DEFAULT_COORDINATOR_CONFIG_DIR = path.join(
  os.homedir(),
  '.drone-coordinator'
);

let coordinatorCertPem: string | undefined;
let beaconApproved = false;
let trustContext: CoordinatorTrustContext | undefined;

interface CoordinatorTrustContext {
  configDir: string;
  coordinatorUrl: string;
  coordinatorHost?: string;
  coordinatorCertDir?: string;
}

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
async function resolveCoordinatorCertPem(
  opts: CoordinatorTrustContext
): Promise<string | undefined> {
  const stored = await loadCoordinatorTrust(opts.configDir);
  if (stored?.tlsCertPem) {
    logger.info('Pinned coordinator certificate loaded from trust file');
    return stored.tlsCertPem;
  }

  if (opts.coordinatorHost && isLocalAddress(opts.coordinatorHost)) {
    const certDir = opts.coordinatorCertDir ?? DEFAULT_COORDINATOR_CONFIG_DIR;
    const certPath = path.join(certDir, 'coordinator-cert.pem');
    if (fs.existsSync(certPath)) {
      const pem = fs.readFileSync(certPath, 'utf-8');
      await saveCoordinatorTrust(opts.configDir, {
        coordinatorUrl: opts.coordinatorUrl,
        tlsCertPem: pem,
      });
      logger.info(`Pinned local coordinator certificate from ${certPath}`);
      return pem;
    }
  }

  return undefined;
}

/**
 * The state a reload re-reads from disk. A running beacon may have its
 * identity, TLS identity and pinned coordinator certificate rewritten under it
 * by a one-shot `--pre-approval-token-path` redemption; a reload captures the
 * new values so the next connect uses them.
 */
export interface CoordinatorTrustSnapshot {
  identity: SwarmNodeIdentity;
  tlsIdentity: TlsIdentity;
  coordinatorCertPem: string | undefined;
}

/**
 * Initialise the coordinator trust state at startup and record the context a
 * later {@link reloadCoordinatorTrust} re-reads from disk.
 */
export async function initCoordinatorTrust(
  opts: CoordinatorTrustContext
): Promise<void> {
  trustContext = opts;
  coordinatorCertPem = await resolveCoordinatorCertPem(opts);
}

/**
 * Re-read the beacon identity, the TLS identity and the pinned coordinator
 * certificate from disk, and update the in-memory pin.
 *
 * All three are reloaded together because a one-shot redemption rewrites all
 * three: reloading the pin alone leaves a regenerated identity (or TLS key)
 * stale, and the next registration is then rejected with a public-key
 * mismatch. Returns undefined when {@link initCoordinatorTrust} has not run.
 */
export async function reloadCoordinatorTrust(): Promise<
  CoordinatorTrustSnapshot | undefined
> {
  if (!trustContext) {
    logger.warn('Coordinator trust reload skipped: not initialised');
    return undefined;
  }
  const ctx = trustContext;
  const beaconId = await resolveBeaconId(undefined, ctx.configDir);
  const identity = await loadOrCreateIdentity(beaconId, ctx.configDir);
  const tlsIdentity = await loadOrCreateTlsIdentity(ctx.configDir);
  const pin = await resolveCoordinatorCertPem(ctx);
  coordinatorCertPem = pin;
  logger.info(
    `Coordinator trust reloaded (identity ${identity.publicKeyHex.slice(0, 16)}..., TLS ${tlsIdentity.fingerprint}, pin ${pin ? 'present' : 'absent'})`
  );
  return { identity, tlsIdentity, coordinatorCertPem: pin };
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
  trustContext = undefined;
}

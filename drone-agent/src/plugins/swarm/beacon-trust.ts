/**
 * Agent-to-beacon TLS trust.
 *
 * The beacon serves a self-signed TLS certificate. A self-signed certificate
 * is its own root, so the agent pins the beacon's certificate PEM as the `ca`
 * value — Node then validates the peer against that exact certificate, and no
 * other certificate chains to it.
 *
 * The beacon PEM is read from the beacon certificate file (`beaconCertPath`).
 * The operator points that at the beacon's `beacon-cert.pem` (for a loopback
 * beacon it is the local file; for a remote beacon the operator copies it).
 */

import { readCertPem } from 'drone-swarm-common';
import { existsSync } from 'node:fs';

export interface BeaconTrustResolution {
  expectedCertPem?: string;
}

/**
 * Resolve the pin for the agent-to-beacon link. Over plain HTTP there is no
 * certificate to pin. Over HTTPS, read the beacon certificate PEM from
 * `certPath` and pin it.
 */
export async function resolveBeaconTrust(opts: {
  beaconUseHttps: boolean;
  certPath: string;
  warn: (message: string) => void;
}): Promise<BeaconTrustResolution> {
  if (!opts.beaconUseHttps) return {};

  if (!existsSync(opts.certPath)) {
    opts.warn(
      `Beacon certificate not found at ${opts.certPath}; cannot pin the beacon TLS certificate. Set swarm.beaconCertPath to the beacon's beacon-cert.pem.`
    );
    return {};
  }

  return { expectedCertPem: await readCertPem(opts.certPath) };
}

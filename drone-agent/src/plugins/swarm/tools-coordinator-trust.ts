/**
 * Coordinator trust handling for the swarm plugin.
 *
 * Surfaces both halves of the coordinator trust gate to the user when the
 * beacon reports them: whether the coordinator's certificate is pinned, and
 * whether the coordinator has approved this beacon.
 */

import type { DronePluginRegistration } from 'drone-core';

/**
 * Check the beacon's coordinator trust state and surface a prominent warning
 * to the user if either half of the both-sides gate is unmet.
 */
export async function surfacePendingCoordinatorTrust(
  baseUrl: string,
  registration: DronePluginRegistration,
  fetchImpl: typeof fetch = fetch
): Promise<void> {
  try {
    const res = await fetchImpl(`${baseUrl}/coordinator/trust`);
    if (!res.ok) {
      return;
    }
    const data = (await res.json()) as {
      fingerprintTrusted: boolean;
      beaconApproved: boolean;
    };
    const ready = data.fingerprintTrusted && data.beaconApproved;
    if (ready) {
      return;
    }

    const lines: string[] = [
      '\n[SECURITY] Swarm sync with the coordinator is not fully established.',
    ];
    if (!data.fingerprintTrusted) {
      lines.push(
        `- The coordinator's TLS certificate is not pinned. Supply a pre-approval token or set the coordinator certificate path.`
      );
    }
    if (!data.beaconApproved) {
      lines.push(`- The coordinator has not yet approved this beacon.`);
    }
    registration.logger.warn(lines.join('\n'));
  } catch (err) {
    registration.logger.warn(
      `Failed to check coordinator trust status: ${err}`
    );
  }
}

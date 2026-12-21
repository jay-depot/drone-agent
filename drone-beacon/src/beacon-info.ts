/**
 * Beacon self-description served by `GET /info` and pushed in the WS
 * `connected` handshake, so an agent can name the beacon it talks to and
 * locate the coordinator without additional configuration.
 *
 * Kept in a leaf module because both the HTTP route and the WebSocket server
 * read it, and `ws-server` cannot import `routes/context` without creating a
 * cycle (`context` imports `ws-server`).
 */
import type { BeaconInfo, CoordinatorLinkStatus } from 'drone-swarm-common';

export type { BeaconInfo, CoordinatorLinkStatus };

let beaconInfo: BeaconInfo = {
  id: 'unknown',
  name: 'unknown',
  coordinatorHost: null,
  coordinatorPort: null,
  coordinatorLink: { configured: false, connected: false },
  sessionKeyDisplacedAt: null,
};

export function setBeaconInfo(
  info: Omit<BeaconInfo, 'coordinatorLink' | 'sessionKeyDisplacedAt'>
) {
  beaconInfo = {
    ...info,
    coordinatorLink: { configured: false, connected: false },
    sessionKeyDisplacedAt: null,
  };
}

/**
 * Record that the coordinator displaced this node's session key. Set once at
 * the moment the holder reissues after a 401 (ADR 333 D9); the agent turns it
 * into a TUI alert.
 */
export function setSessionKeyDisplaced(at: number) {
  beaconInfo = { ...beaconInfo, sessionKeyDisplacedAt: at };
}

/**
 * Record the live coordinator reverse-channel state. Called by
 * `coordinator-ws` on every connect, every disconnect, and on stop.
 *
 * `configured` is owned by the client that starts the link, not by the
 * caller of this function: an agent must be able to tell "no coordinator"
 * apart from "coordinator configured but unreachable".
 */
export function setCoordinatorLink(link: CoordinatorLinkStatus) {
  beaconInfo = { ...beaconInfo, coordinatorLink: link };
}

export function getBeaconInfo(): BeaconInfo {
  return beaconInfo;
}

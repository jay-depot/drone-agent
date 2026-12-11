/**
 * The beacon's self-description, sent over `GET /info` and pushed in the
 * agent WebSocket `connected` handshake.
 *
 * Both the beacon and the agent import these types so the wire payload has
 * ONE definition. The beacon keeps the module state that holds the value.
 */

/** Whether the beacon has a working coordinator reverse channel right now. */
export type CoordinatorLinkStatus = {
  /** True when the beacon is configured with a coordinator at all. */
  configured: boolean;
  /** True only while the reverse-channel WebSocket is open. */
  connected: boolean;
};

/** The beacon's self-description. */
export type BeaconInfo = {
  id: string;
  name: string;
  coordinatorHost: string | null;
  coordinatorPort: number | null;
  /** Live state of the beacon-to-coordinator reverse channel. */
  coordinatorLink: CoordinatorLinkStatus;
};

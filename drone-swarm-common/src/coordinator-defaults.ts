/**
 * Defaults for the coordinator's primary (beacon-facing) port. Both the
 * coordinator (server) and the beacon (client) read these, so the two
 * defaults cannot drift apart.
 */

/** The coordinator's primary port. */
export const DEFAULT_COORDINATOR_PORT = 3456;

/** True when the coordinator's primary port uses HTTPS. */
export const DEFAULT_COORDINATOR_USE_HTTPS = true;

/** Request timeout for the beacon's outbound coordinator HTTP calls. */
export const DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS = 15_000;

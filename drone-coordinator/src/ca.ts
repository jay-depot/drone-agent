import type { CaIdentity } from 'drone-swarm-common';

let swarmCa: CaIdentity | undefined;

/** Leaf cert lifetime in hours for CA-issued client certs (default 24). */
let clientCertTtlHours = 24;

/**
 * Record the swarm CA identity so issuance modules can sign CSRs without
 * threading the identity through every route. Set at startup when the CA
 * loads (always, not only when HTTPS is on — the CA is cheap to load and the
 * issuer must be present when a node first enrolls).
 */
export function setSwarmCa(ca: CaIdentity): void {
  swarmCa = ca;
}

/** The loaded swarm CA, or undefined before startup load. */
export function getSwarmCa(): CaIdentity | undefined {
  return swarmCa;
}

/** Set the leaf cert lifetime from the `ca.clientCertTtlHours` config key. */
export function setClientCertTtlHours(hours: number): void {
  clientCertTtlHours = hours;
}

/** The configured leaf cert lifetime in hours. */
export function getClientCertTtlHours(): number {
  return clientCertTtlHours;
}

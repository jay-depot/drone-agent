let fingerprint: string | undefined;
let certPem: string | undefined;

/**
 * Record the coordinator's TLS identity (certificate fingerprint and PEM) so
 * other modules can report the fingerprint and mint pre-approval tokens with
 * the certificate PEM. Set at startup when HTTPS is enabled.
 */
export function setCoordinatorTls(next: {
  fingerprint?: string;
  certPem?: string;
}): void {
  fingerprint = next.fingerprint;
  certPem = next.certPem;
}

/**
 * The coordinator's TLS certificate fingerprint, or undefined if HTTPS is not
 * enabled.
 */
export function getCoordinatorFingerprint(): string | undefined {
  return fingerprint;
}

/**
 * The coordinator's TLS certificate PEM, or undefined if HTTPS is not enabled.
 * Used as the pinned `ca` value in pre-approval tokens.
 */
export function getCoordinatorCertPem(): string | undefined {
  return certPem;
}

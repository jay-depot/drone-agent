/**
 * Agent-to-beacon TLS trust.
 *
 * The beacon serves a self-signed TLS certificate. Standard CA validation
 * cannot apply, so the agent pins the certificate's SHA-256 fingerprint
 * instead (the same mechanism the beacon uses for the coordinator — ADR 122).
 *
 * When the beacon is local (loopback host) the agent reads the beacon's
 * certificate file directly and pins that fingerprint — an exact, zero
 * ceremony verification. When the beacon is remote, the agent falls back to
 * trust-on-first-use: the first observed fingerprint is stored, and later
 * connections are verified against it.
 */

import { readCertFingerprint } from 'drone-swarm-common';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

const TRUST_FILENAME = 'beacon-tls-fingerprint.json';

export interface BeaconTrust {
  beaconUrl: string;
  tlsFingerprint: string;
}

/** Load the stored beacon trust record, or undefined when absent/unreadable. */
export async function loadBeaconTrust(
  trustDir: string
): Promise<BeaconTrust | undefined> {
  const file = path.join(trustDir, TRUST_FILENAME);
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(await readFile(file, 'utf-8')) as BeaconTrust;
  } catch {
    return undefined;
  }
}

/** Persist a beacon trust record (mode 0600). */
export async function saveBeaconTrust(
  trustDir: string,
  trust: BeaconTrust
): Promise<void> {
  if (!existsSync(trustDir)) await mkdir(trustDir, { recursive: true });
  await writeFile(
    path.join(trustDir, TRUST_FILENAME),
    JSON.stringify(trust, null, 2),
    { mode: 0o600 }
  );
}

/** True when `host` names the local machine. */
export function isLoopbackHost(host: string): boolean {
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

export interface BeaconTrustResolution {
  expectedFingerprint?: string;
  onFirstFingerprint?: (fp: string) => void;
}

/**
 * Decide the pin for the agent-to-beacon link. When the beacon is local, read
 * its certificate file and pin the fingerprint. When the beacon is remote, use
 * the stored fingerprint, or observe it on the first connection (TOFU).
 */
export async function resolveBeaconTrust(opts: {
  baseUrl: string;
  beaconHost: string;
  beaconUseHttps: boolean;
  certPath: string;
  trustDir: string;
  warn: (message: string) => void;
}): Promise<BeaconTrustResolution> {
  if (!opts.beaconUseHttps) return {};

  if (isLoopbackHost(opts.beaconHost) && existsSync(opts.certPath)) {
    try {
      const fp = await readCertFingerprint(opts.certPath);
      return { expectedFingerprint: fp };
    } catch (err) {
      opts.warn(
        `Could not read beacon certificate at ${opts.certPath}: ${err}`
      );
    }
  }

  const stored = await loadBeaconTrust(opts.trustDir);
  if (stored && stored.beaconUrl === opts.baseUrl) {
    return { expectedFingerprint: stored.tlsFingerprint };
  }

  return {
    onFirstFingerprint: fp => {
      opts.warn(
        `Observed beacon TLS fingerprint (TOFU): ${fp}. ` +
          `Stored for future connections to ${opts.baseUrl}.`
      );
      void saveBeaconTrust(opts.trustDir, {
        beaconUrl: opts.baseUrl,
        tlsFingerprint: fp,
      });
    },
  };
}

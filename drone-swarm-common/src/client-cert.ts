import { execFile } from 'child_process';
import { promisify } from 'util';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { logger } from './logger.js';
import type { SwarmNodeIdentity } from './identity.js';

const execFileAsync = promisify(execFile);

const CLIENT_CERT_FILENAME = 'node-client-cert.pem';
const CERT_BLOCK_RE =
  /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/;
const KEY_BLOCK_RE =
  /-----BEGIN PRIVATE KEY-----[\s\S]*?-----END PRIVATE KEY-----/;

function normalizePem(block: string): string {
  return `${block.trim()}\n`;
}

/**
 * A CA-issued client certificate and the identity key it wraps (ADR 317).
 * The key is the node's long-lived Ed25519 identity key; the cert is a cache.
 */
export interface ClientCert {
  certPem: string;
  keyPem: string;
}

/**
 * Generate a PKCS#10 CSR from the node's identity key with `CN=<nodeId>`.
 * The private key touches a 0600 temp file for the openssl invocation only.
 */
export async function generateCsr(
  nodeId: string,
  privateKeyPem: string
): Promise<string> {
  if (/[\r\n\0]/.test(nodeId)) {
    throw new Error('Invalid nodeId: must not contain newlines or null bytes');
  }
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drone-csr-'));
  const keyPath = path.join(tmpDir, 'key.pem');
  const csrPath = path.join(tmpDir, 'csr.pem');
  try {
    await fsp.writeFile(keyPath, privateKeyPem, { mode: 0o600 });
    await execFileAsync('openssl', [
      'req',
      '-new',
      '-key',
      keyPath,
      '-subj',
      `/CN=${nodeId}`,
      '-out',
      csrPath,
    ]);
    return await fsp.readFile(csrPath, 'utf-8');
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
}

interface CachedCert extends ClientCert {
  cert: crypto.X509Certificate;
}

/**
 * Parse the client-cert cache file into a ClientCert, or undefined when the
 * file is absent, corrupt, or missing either PEM block.
 */
export async function readClientCertCache(
  configDir: string
): Promise<ClientCert | undefined> {
  let raw: string;
  try {
    raw = await fsp.readFile(
      path.join(configDir, CLIENT_CERT_FILENAME),
      'utf-8'
    );
  } catch {
    return undefined;
  }
  const certPem = CERT_BLOCK_RE.exec(raw)?.[0];
  const keyPem = KEY_BLOCK_RE.exec(raw)?.[0];
  if (!certPem || !keyPem) return undefined;
  return {
    certPem: normalizePem(certPem),
    keyPem: normalizePem(keyPem),
  };
}

/**
 * Write the client-cert cache atomically (tmp+rename, mode 0600). The cert
 * is parsed first so a malformed PEM never poisons the cache.
 */
export async function writeClientCertCache(
  configDir: string,
  cert: ClientCert
): Promise<void> {
  new crypto.X509Certificate(cert.certPem);
  const cachePath = path.join(configDir, CLIENT_CERT_FILENAME);
  const tmpPath = `${cachePath}.tmp-${process.pid}-${Date.now()}`;
  await fsp.writeFile(tmpPath, `${cert.certPem}\n${cert.keyPem}`, {
    mode: 0o600,
  });
  await fsp.rename(tmpPath, cachePath);
}

/**
 * Read the client-cert cache and return it only when the certificate has not
 * expired. Extensions present this cert on the reverse channel; an expired
 * cert falls back to the legacy RSA identity (the renewal loop is out of
 * scope for extensions — re-issuance happens on restart, ADR 317).
 */
export async function loadFreshClientCert(
  configDir: string
): Promise<ClientCert | undefined> {
  const cached = await readClientCertCache(configDir);
  if (!cached) return undefined;
  try {
    if (
      new crypto.X509Certificate(cached.certPem).validToDate.getTime() >
      Date.now()
    ) {
      return cached;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function readCache(configDir: string): Promise<CachedCert | undefined> {
  const parsed = await readClientCertCache(configDir);
  if (!parsed) return undefined;
  try {
    return { ...parsed, cert: new crypto.X509Certificate(parsed.certPem) };
  } catch {
    return undefined;
  }
}

function isFresh(cert: crypto.X509Certificate, now: number): boolean {
  const validFrom = cert.validFromDate.getTime();
  const validTo = cert.validToDate.getTime();
  const remaining = validTo - now;
  return remaining >= (validTo - validFrom) / 2;
}

async function issueAndCache(
  configDir: string,
  nodeId: string,
  identity: SwarmNodeIdentity,
  issue: (csrPem: string) => Promise<{ certPem: string; notAfter: number }>
): Promise<ClientCert> {
  const csrPem = await generateCsr(nodeId, identity.privateKeyPem);
  const issued = await issue(csrPem);
  const next: ClientCert = {
    certPem: normalizePem(issued.certPem),
    keyPem: identity.privateKeyPem,
  };
  // writeClientCertCache parses the cert first, so a malformed response
  // throws here instead of poisoning the cache.
  await writeClientCertCache(configDir, next);
  return next;
}

/**
 * Load a cached CA-issued client cert or mint a new one via `issue` (ADR 317).
 *
 * Freshness: a cached cert is reused until half its lifetime remains; past
 * that it is reissued. Fail-soft: when reissuing fails, a still-valid cached
 * cert is kept (presentation continues; renewal retries on the next call) and
 * only an expired-or-absent cert yields `undefined`. The caller treats
 * `undefined` as "present the legacy RSA identity instead" (transition path).
 */
export async function loadOrIssueClientCert(opts: {
  configDir: string;
  nodeId: string;
  identity: SwarmNodeIdentity;
  issue: (csrPem: string) => Promise<{ certPem: string; notAfter: number }>;
  /**
   * Report an issuance/enrollment failure. Defaults to a warn on every
   * failure; a caller with a fast retry loop supplies a noise guard that
   * logs once per contiguous failure streak instead (ADR 317 follow-up).
   */
  reportIssueFailure?: (message: string) => void;
}): Promise<ClientCert | undefined> {
  const {
    configDir,
    nodeId,
    identity,
    issue,
    reportIssueFailure = message => logger.warn(message),
  } = opts;
  const cached = await readCache(configDir);
  const now = Date.now();

  if (cached) {
    const expired = cached.cert.validToDate.getTime() <= now;
    if (!expired && isFresh(cached.cert, now)) {
      return { certPem: cached.certPem, keyPem: cached.keyPem };
    }
    try {
      return await issueAndCache(configDir, nodeId, identity, issue);
    } catch (err) {
      if (expired) {
        reportIssueFailure(
          `Client-cert reissue failed and the cached cert is expired: ${err}`
        );
        return undefined;
      }
      reportIssueFailure(
        `Client-cert reissue failed; keeping the still-valid cached cert: ${err}`
      );
      return { certPem: cached.certPem, keyPem: cached.keyPem };
    }
  }

  try {
    return await issueAndCache(configDir, nodeId, identity, issue);
  } catch (err) {
    reportIssueFailure(`Client-cert enrollment failed: ${err}`);
    return undefined;
  }
}

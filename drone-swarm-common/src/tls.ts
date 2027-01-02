import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import path from 'path';
import crypto from 'crypto';
import pino from 'pino';

const execFileAsync = promisify(execFile);

let logger: pino.Logger = pino({ name: 'drone-swarm-common', level: 'silent' });

export function setTlsLogger(l: pino.Logger): void {
  logger = l;
}

export interface TlsIdentity {
  certPath: string;
  keyPath: string;
  fingerprint: string;
  certPem: string;
  keyPem: string;
}

/**
 * Return the SHA-256 fingerprint of a certificate in PEM form (hex, no colons).
 */
export function fingerprintCertPem(certPem: string): string {
  const cert = new crypto.X509Certificate(certPem);
  return cert.fingerprint256.replace(/:/g, '').toLowerCase();
}

/**
 * Read a certificate file and return its SHA-256 fingerprint.
 */
export async function readCertFingerprint(certPath: string): Promise<string> {
  const pem = await fs.promises.readFile(certPath, 'utf-8');
  return fingerprintCertPem(pem);
}

/**
 * Read a certificate file and return its PEM contents.
 */
export async function readCertPem(certPath: string): Promise<string> {
  return fs.promises.readFile(certPath, 'utf-8');
}

/**
 * Generate a self-signed TLS certificate using openssl.
 */
async function generateTlsCertificateWithOpenssl(
  configDir: string,
  commonName: string = 'localhost'
): Promise<{ certPem: string; keyPem: string }> {
  if (/[/\\\0]/.test(commonName)) {
    throw new Error(
      `Invalid commonName: must not contain '/', '\\', or null bytes`
    );
  }
  const tempDir = configDir;

  try {
    // Use -subj with just CN (no O= to avoid + being interpreted as RDN separator).
    // execFileAsync with an explicit argv array avoids shell injection from commonName/tempDir.
    await execFileAsync(
      'openssl',
      [
        'req',
        '-x509',
        '-newkey',
        'rsa:2048',
        '-keyout',
        path.join(tempDir, 'temp-key.pem'),
        '-out',
        path.join(tempDir, 'temp-cert.pem'),
        '-days',
        '365',
        '-nodes',
        '-subj',
        `/CN=${commonName}`,
        '-addext',
        'subjectAltName=DNS:localhost,IP:127.0.0.1',
      ],
      { encoding: 'buffer' }
    );

    const certPem = await fs.promises.readFile(
      path.join(tempDir, 'temp-cert.pem'),
      'utf-8'
    );
    const keyPem = await fs.promises.readFile(
      path.join(tempDir, 'temp-key.pem'),
      'utf-8'
    );

    await fs.promises.unlink(path.join(tempDir, 'temp-cert.pem'));
    await fs.promises.unlink(path.join(tempDir, 'temp-key.pem'));

    return { certPem, keyPem };
  } catch (err) {
    try {
      if (fs.existsSync(path.join(tempDir, 'temp-cert.pem')))
        await fs.promises.unlink(path.join(tempDir, 'temp-cert.pem'));
      if (fs.existsSync(path.join(tempDir, 'temp-key.pem')))
        await fs.promises.unlink(path.join(tempDir, 'temp-key.pem'));
    } catch {
      // Cleanup is best-effort — ignore failures
    }
    throw err;
  }
}

/**
 * Load existing TLS identity from disk or generate new one.
 */
export async function loadOrCreateTlsIdentity(
  configDir: string,
  serviceName: string = 'beacon',
  commonName: string = 'localhost'
): Promise<TlsIdentity> {
  const certPath = path.join(configDir, `${serviceName}-cert.pem`);
  const keyPath = path.join(configDir, `${serviceName}-key.pem`);

  if (fs.existsSync(certPath) && fs.existsSync(keyPath)) {
    try {
      const certPem = await fs.promises.readFile(certPath, 'utf-8');
      const keyPem = await fs.promises.readFile(keyPath, 'utf-8');
      const fingerprint = fingerprintCertPem(certPem);

      logger.info(
        `Loaded existing TLS certificate (fingerprint: ${fingerprint})`
      );
      return { certPath, keyPath, fingerprint, certPem, keyPem };
    } catch (err) {
      logger.warn(`Failed to load TLS certificate, generating new one: ${err}`);
    }
  }

  if (!fs.existsSync(configDir)) {
    fs.mkdirSync(configDir, { recursive: true });
  }

  let certPem: string;
  let keyPem: string;

  try {
    const result = await generateTlsCertificateWithOpenssl(
      configDir,
      commonName
    );
    certPem = result.certPem;
    keyPem = result.keyPem;
  } catch {
    throw new Error(
      'Certificate generation failed. Install openssl or provide certificates manually.'
    );
  }

  const fingerprint = fingerprintCertPem(certPem);

  await fs.promises.writeFile(certPath, certPem);
  await fs.promises.writeFile(keyPath, keyPem);
  fs.chmodSync(keyPath, 0o600);

  logger.info(
    `Generated and saved new TLS certificate (fingerprint: ${fingerprint})`
  );
  return { certPath, keyPath, fingerprint, certPem, keyPem };
}

/**
 * Get TLS options for HTTPS server.
 */
export function getTlsOptions(identity: TlsIdentity): {
  cert: Buffer;
  key: Buffer;
} {
  return {
    cert: Buffer.from(identity.certPem),
    key: Buffer.from(identity.keyPem),
  };
}

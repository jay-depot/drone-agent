import { execFile } from 'child_process';
import { promisify } from 'util';
import fs from 'fs';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';
import crypto from 'crypto';
import { logger } from './logger.js';

const execFileAsync = promisify(execFile);

const CA_KEY_FILENAME = 'coordinator-ca-key.pem';
const CA_CERT_FILENAME = 'coordinator-ca-cert.pem';
const CA_SUBJECT = '/CN=drone-swarm-ca';
const CA_DAYS = '3650';

/**
 * The swarm certificate authority held by the coordinator.
 *
 * `certs` is the parsed bundle from the cert file (rotation may append a
 * second cert); the current CA cert is first. `keyPem` signs new leaf certs.
 */
export interface CaIdentity {
  keyPem: string;
  certs: string[];
  certPath: string;
  keyPath: string;
}

const CERT_PEM_PATTERN =
  /-----BEGIN CERTIFICATE-----[\s\S]*?-----END CERTIFICATE-----/g;

function splitCertBundle(pem: string): string[] {
  const matches = pem.match(CERT_PEM_PATTERN);
  if (!matches) return [];
  return matches.map((block) => `${block.trim()}\n`);
}

/**
 * Load the swarm CA from `<configDir>` or generate a new self-signed pair.
 * The key is written PKCS#8 with mode 0600; the cert file may hold a bundle
 * of CA certs (current first) for rotation.
 */
export async function loadOrCreateCaIdentity(
  configDir: string
): Promise<CaIdentity> {
  const keyPath = path.join(configDir, CA_KEY_FILENAME);
  const certPath = path.join(configDir, CA_CERT_FILENAME);

  if (fs.existsSync(keyPath) && fs.existsSync(certPath)) {
    try {
      const keyPem = await fsp.readFile(keyPath, 'utf-8');
      const certs = splitCertBundle(await fsp.readFile(certPath, 'utf-8'));
      if (keyPem.includes('PRIVATE KEY') && certs.length > 0) {
        const mode = (await fsp.stat(keyPath)).mode;
        if (mode & 0o077) await fsp.chmod(keyPath, 0o600);
        return { keyPem, certs, certPath, keyPath };
      }
    } catch (err) {
      logger.warn(`Failed to load swarm CA, generating a new one: ${err}`);
    }
  }

  if (!fs.existsSync(configDir)) {
    await fsp.mkdir(configDir, { recursive: true });
  }

  await execFileAsync('openssl', [
    'genpkey',
    '-algorithm',
    'ed25519',
    '-out',
    keyPath,
  ]);
  await fsp.chmod(keyPath, 0o600);
  await execFileAsync('openssl', [
    'req',
    '-x509',
    '-key',
    keyPath,
    '-out',
    certPath,
    '-days',
    CA_DAYS,
    '-subj',
    CA_SUBJECT,
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  ]);

  const keyPem = await fsp.readFile(keyPath, 'utf-8');
  const certs = splitCertBundle(await fsp.readFile(certPath, 'utf-8'));
  logger.info(`Swarm CA ready (cert: ${certPath})`);
  return { keyPem, certs, certPath, keyPath };
}

/**
 * Sign a CSR with the swarm CA and return the leaf cert plus its expiry
 * (epoch ms). Temp files live in os.tmpdir() with mode 0600 and are removed
 * afterwards. The serial is a fresh random 64-bit value per issuance.
 */
export async function signCsr(
  ca: CaIdentity,
  csrPem: string,
  ttlHours: number
): Promise<{ certPem: string; notAfter: number }> {
  const days = Math.max(1, Math.ceil(ttlHours / 24));
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drone-ca-sign-'));
  const csrPath = path.join(tmpDir, 'csr.pem');
  const extPath = path.join(tmpDir, 'leaf-ext.cnf');
  const caCertPath = path.join(tmpDir, 'ca-cert.pem');
  const leafPath = path.join(tmpDir, 'leaf.pem');
  try {
    await fsp.writeFile(csrPath, csrPem, { mode: 0o600 });
    await fsp.writeFile(
      extPath,
      'basicConstraints=CA:FALSE\nkeyUsage=digitalSignature\nextendedKeyUsage=clientAuth\n',
      { mode: 0o600 }
    );
    const currentCaCert = ca.certs[0];
    if (!currentCaCert) {
      throw new Error('Swarm CA bundle is empty');
    }
    await fsp.writeFile(caCertPath, currentCaCert, { mode: 0o600 });
    const serial = crypto.randomBytes(8).toString('hex');
    await execFileAsync('openssl', [
      'x509',
      '-req',
      '-in',
      csrPath,
      '-CA',
      caCertPath,
      '-CAkey',
      ca.keyPath,
      '-set_serial',
      `0x${serial}`,
      '-days',
      String(days),
      '-extfile',
      extPath,
      '-out',
      leafPath,
    ]);
    const certPem = await fsp.readFile(leafPath, 'utf-8');
    const notAfter = new crypto.X509Certificate(certPem).validToDate.getTime();
    return { certPem, notAfter };
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
}

/**
 * Extract the CSR's public key as base64-encoded SPKI DER — the same form
 * `SwarmNodeIdentity.publicKey` uses, so the coordinator can match a CSR
 * directly against the registered `beacon_trust.public_key`.
 */
export async function csrPublicKeyBase64(csrPem: string): Promise<string> {
  const tmpDir = await fsp.mkdtemp(path.join(os.tmpdir(), 'drone-csr-'));
  const csrPath = path.join(tmpDir, 'csr.pem');
  try {
    await fsp.writeFile(csrPath, csrPem, { mode: 0o600 });
    const { stdout } = await execFileAsync(
      'openssl',
      ['req', '-in', csrPath, '-noout', '-pubkey'],
      { encoding: 'utf-8' }
    );
    const der = stdout
      .replace('-----BEGIN PUBLIC KEY-----', '')
      .replace('-----END PUBLIC KEY-----', '')
      .replace(/\s+/g, '');
    return Buffer.from(der, 'base64').toString('base64');
  } finally {
    await fsp.rm(tmpDir, { recursive: true, force: true });
  }
}

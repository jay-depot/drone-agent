import { execFile } from 'child_process';
import { promisify } from 'util';
import fsp from 'fs/promises';
import os from 'os';
import path from 'path';

const execFileAsync = promisify(execFile);

/**
 * Generate a PKCS#10 CSR from a private key with `CN=<nodeId>`. The private
 * key touches a 0600 temp file for the openssl invocation only, then the temp
 * directory is removed. Used by the session-key minter (ADR 333) and by
 * pre-approval redemption.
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

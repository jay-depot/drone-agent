import os from 'node:os';

function normalize(address: string): string {
  let value = address;
  if (value.startsWith('::ffff:')) value = value.slice(7);
  return value.replace(/^\[|\]$/g, '');
}

function isLoopback(normalized: string): boolean {
  if (normalized === '::1') return true;
  if (/^127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(normalized)) return true;
  return false;
}

/**
 * True when `address` is loopback or an address on a local network
 * interface. Accepts an IP literal only; a hostname returns false.
 */
export function isLocalAddress(address: string | undefined): boolean {
  if (!address) return false;
  const normalized = normalize(address);
  if (isLoopback(normalized)) return true;
  for (const infos of Object.values(os.networkInterfaces())) {
    for (const info of infos ?? []) {
      if (normalize(info.address) === normalized) return true;
    }
  }
  return false;
}

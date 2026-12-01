/**
 * Migration Service — Beacon HTTP client helpers.
 */

import { getBeaconUrl } from './helpers.js';
import type { AssetType, SwarmScope } from './types.js';

export type BeaconWriteResult = { ok: true } | { ok: false; error: string };

async function readErrorMessage(res: Response): Promise<string> {
  try {
    const data = (await res.json()) as { error?: unknown };
    if (typeof data?.error === 'string' && data.error.length > 0) {
      return data.error;
    }
  } catch {
    // The body is not JSON. Use the status below.
  }
  return `HTTP ${res.status}`;
}

export function getBeaconEndpoint(type: AssetType): string {
  switch (type) {
    case 'persona':
      return '/personas';
    case 'skill':
      return '/skills';
    case 'insight':
      return '/insights';
    case 'principle':
      return '/principles';
    case 'wiki':
      return '/wiki';
    case 'macro':
      return '/macros';
  }
}

export function getBeaconItemEndpoint(type: AssetType, id: string): string {
  return `${getBeaconEndpoint(type)}/${encodeURIComponent(id)}`;
}

/**
 * Read a single asset from the beacon (or proxied coordinator).
 */
export async function fetchBeaconAsset(
  type: AssetType,
  id: string,
  scope?: SwarmScope,
  beaconHost?: string,
  beaconPort?: number
): Promise<Record<string, unknown> | null> {
  const baseUrl = getBeaconUrl(beaconHost, beaconPort);
  const endpoint = getBeaconItemEndpoint(type, id);
  const query = scope ? `?scope=${scope}` : '';
  try {
    const res = await fetch(`${baseUrl}${endpoint}${query}`);
    if (!res.ok) return null;
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * POST an asset to the beacon.
 */
export async function postBeaconAsset(
  type: AssetType,
  body: Record<string, unknown>,
  scope?: SwarmScope,
  beaconHost?: string,
  beaconPort?: number
): Promise<BeaconWriteResult> {
  const baseUrl = getBeaconUrl(beaconHost, beaconPort);
  const endpoint = getBeaconEndpoint(type);
  const payload = scope ? { ...body, scope } : body;
  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * PUT an asset to the beacon (for wiki pages which use PUT).
 */
export async function putBeaconAsset(
  type: AssetType,
  id: string,
  body: Record<string, unknown>,
  scope?: SwarmScope,
  beaconHost?: string,
  beaconPort?: number
): Promise<BeaconWriteResult> {
  const baseUrl = getBeaconUrl(beaconHost, beaconPort);
  const endpoint = getBeaconItemEndpoint(type, id);
  const payload = scope ? { ...body, scope } : body;
  try {
    const res = await fetch(`${baseUrl}${endpoint}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * DELETE an asset from the beacon.
 */
export async function deleteBeaconAsset(
  type: AssetType,
  id: string,
  scope?: SwarmScope,
  beaconHost?: string,
  beaconPort?: number
): Promise<BeaconWriteResult> {
  const baseUrl = getBeaconUrl(beaconHost, beaconPort);
  const endpoint = getBeaconItemEndpoint(type, id);
  const query = scope ? `?scope=${scope}` : '';
  try {
    const res = await fetch(`${baseUrl}${endpoint}${query}`, {
      method: 'DELETE',
    });
    if (!res.ok) return { ok: false, error: await readErrorMessage(res) };
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

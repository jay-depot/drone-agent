/**
 * Migration Service — shared types for identity asset migration.
 */

export type AssetType =
  'persona' | 'skill' | 'insight' | 'principle' | 'wiki' | 'macro';

export type LocalScope = 'project' | 'user';
export type SwarmScope = 'beacon' | 'coordinator';
export type MigrateScope = LocalScope | SwarmScope;

export interface MigrateOptions {
  /** Type of asset to migrate. */
  type?: AssetType;
  /** Specific asset id to migrate (omit for batch). */
  id?: string;
  /** Source scope (for batch or demote). */
  from?: MigrateScope;
  /** Target scope. */
  to: MigrateScope;
  /** When true, delete source after successful copy. */
  move?: boolean;
  /** Optional backup path — write raw asset file before migrating. */
  backupTo?: string;
  /** When true, pull from swarm to local (demote). */
  pull?: boolean;
  /** Source scope for pull operations. */
  scope?: MigrateScope;
  /** Owning persona id (for persona-owned skills). */
  personaId?: string;
  /** Beacon host override. */
  beaconHost?: string;
  /** Beacon port override. */
  beaconPort?: number;
  /** Whether the beacon link uses HTTPS (selects scheme + enables pinning). */
  beaconUseHttps?: boolean;
  /** Pinned fetch for the beacon (used when `beaconUseHttps`). */
  fetchImpl?: typeof fetch;
}

export interface AssetInfo {
  type: AssetType;
  id: string;
  scope: MigrateScope;
  name: string;
  description: string;
  /** Owning persona id, when this is a persona-owned skill. */
  personaId?: string;
  /** Path to the local file (for local assets). */
  filePath?: string;
}

export interface MigrateResult {
  success: boolean;
  assetType: AssetType;
  assetId: string;
  fromScope: MigrateScope;
  toScope: MigrateScope;
  error?: string;
}

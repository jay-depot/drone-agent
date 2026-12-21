// Shared types imported from drone-core
export type {
  Persona,
  Skill,
  Macro,
  CreatePersonaRequest,
  CreateSkillRequest,
  CreateMacroRequest,
} from 'drone-core';

// === Coordinator-specific types ===

export interface Beacon {
  id: string;
  name: string;
  host: string;
  port: number | null;
  connectedAt: number;
  lastHeartbeat: number;
  spawnRoots?: string[];
  defaultSpawnRoot?: string;
}

export interface RegisterBeaconRequest {
  id: string;
  name: string;
  host: string;
  port?: number;
  publicKey?: string; // Ed25519 public key (base64)
  fingerprintConfirmed?: boolean; // Beacon has confirmed coordinator fingerprint (TOFU)
  spawnRoots?: string[];
  defaultSpawnRoot?: string;
  /**
   * Present when the caller is a swarm extension: it declares a capability
   * manifest over /ws/beacon. Extensions have no listen port.
   */
  extension?: { protocolVersion: number };
}

// === Beacon Trust Types ===

export type BeaconTrustStatus = 'pending' | 'approved' | 'rejected';

export interface BeaconTrust {
  beaconId: string;
  name: string;
  publicKey: string; // Ed25519 public key (base64)
  host: string;
  port: number | null;
  status: BeaconTrustStatus;
  approvedAt: number | null;
  fingerprintConfirmedAt: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface RegisterBeaconTrustRequest {
  id: string;
  name: string;
  host: string;
  port?: number;
  publicKey: string;
  fingerprintConfirmed?: boolean; // Beacon has confirmed coordinator fingerprint (TOFU)
  /**
   * Present when the caller is a swarm extension: it declares a capability
   * manifest over /ws/beacon. Extensions have no listen port.
   */
  extension?: { protocolVersion: number };
}

export interface BeaconStatusResponse {
  status: BeaconTrustStatus;
  fingerprintConfirmed?: boolean; // True once the beacon confirmed the coordinator fingerprint
}

/** Body of POST /api/beacons/trust/issue (ADR 317). The signature covers
 * `${nodeId}:${timestamp}:${csrPem}` and is verified against the registered
 * node identity before the CA signs anything.
 */
export interface IssueClientCertBody {
  nodeId: string;
  timestamp: number;
  csrPem: string;
  sig: string;
  /**
   * `identity` (default) resolves the CSR by its own public key against
   * `beacon_trust`. `session` issues a session key: the CSR holds an
   * ephemeral key, so the request is authenticated by the identity-key
   * signature and the node is resolved by `nodeId` (ADR 333).
   */
  profile?: 'identity' | 'session';
}

export interface BeaconSession {
  id: string;
  beaconId: string;
  agentId: string;
  personaId: string | null;
  connectedAt: number;
  disconnectedAt: number | null;
  durationMs: number | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateSessionRequest {
  id: string;
  agentId: string;
  personaId?: string;
}

export interface EndSessionRequest {
  disconnectedAt: number;
  durationMs: number;
}

// === Knowledge Types ===

export type KnowledgeType =
  'fact' | 'preference' | 'skill_pattern' | 'principle';

export interface Knowledge {
  id: string;
  type: KnowledgeType;
  key: string;
  value: string; // JSON-encoded content
  sourceBeaconId: string | null;
  sourceAgentId: string | null;
  confidence: number;
  createdAt: number;
  updatedAt: number;
}

export interface CreateKnowledgeRequest {
  id: string;
  type: KnowledgeType;
  key: string;
  value: string;
  sourceBeaconId?: string;
  sourceAgentId?: string;
  confidence?: number;
}

export interface UpdateKnowledgeRequest {
  type?: KnowledgeType;
  key?: string;
  value?: string;
  confidence?: number;
}

export interface SearchKnowledgeQuery {
  q?: string; // Search query
  type?: KnowledgeType; // Filter by type
}

// === Spawn Types ===

export interface SpawnConfig {
  model?: string;
  preamble?: string;
  workingDir?: string;
  env?: Record<string, string>;
  extensionHint?: string;
}

export interface SpawnRequest {
  targetBeaconId: string;
  personaId?: string;
  task?: string;
  config?: SpawnConfig;
  spawnId?: string;
}

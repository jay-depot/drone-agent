// Types matching the coordinator's API responses

export interface PreApprovalToken {
  durableId: string;
  pubKey: string;
  tlsFingerprint: string;
  burnKey: string;
  sig: string;
}

export interface PreApprovalTokenEntry {
  durableId: string;
  label: string | null;
  issuedAt: number;
  expiresAt: number;
  burnedAt: number | null;
  burnedBy: string | null;
}

export interface Beacon {
  id: string;
  name: string;
  host: string;
  port: number | null;
  connected?: boolean;
  connectedAt: number;
  lastHeartbeat: number;
  trustStatus?: 'pending' | 'approved' | 'rejected' | null;
  publicKey?: string | null;
  verificationCode?: string | null;
  fingerprintConfirmed?: boolean | null;
  spawnRoots?: string[];
  defaultSpawnRoot?: string;
}

export interface BeaconDetail extends Beacon {
  beaconId?: string;
  tlsFingerprint?: string | null;
  verificationCode?: string | null;
  fingerprintConfirmed?: boolean | null;
}

export interface AgentLocation {
  agentId: string;
  beaconId: string;
  personaId: string | null;
  connectedAt: number;
  lastHeartbeat: number;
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
  beaconName?: string;
  beaconHost?: string;
  beaconPort?: number;
}

export interface SwarmSession {
  id: string;
  personaId: string | null;
  beaconId: string;
  status: string;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  interactive?: boolean;
}

export interface SwarmEvent {
  id: string;
  sessionId: string;
  correlationId: string | null;
  type: string;
  payload: string | null;
  metadata: string | null;
  createdAt: number;
}

export interface Persona {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  scope: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreatePersonaRequest {
  id: string;
  name?: string;
  description?: string;
  systemPrompt: string;
  scope?: string;
}

export interface Skill {
  key: string;
  id: string;
  name: string;
  description: string;
  trigger: string;
  body: string;
  scope: string;
  personaId: string | null;
  createdAt: number;
  updatedAt: number;
}

export interface CreateSkillRequest {
  id: string;
  name: string;
  description: string;
  trigger: string;
  body: string;
  scope?: string;
  personaId?: string | null;
}

export interface Macro {
  id: string;
  description: string;
  body: string;
  scope: string;
  createdAt: number;
  updatedAt: number;
}

export interface CreateMacroRequest {
  id: string;
  body: string;
}

export interface CoordinatorConfigEntry {
  key: string;
  value: string;
  secret: boolean;
  description?: string | null;
  updatedAt: number;
}

export interface SwarmFragment {
  id: string;
  target: string;
  content: string;
  phase: 'header' | 'footer';
  scope: 'local' | 'coordinator';
  createdAt: number;
  updatedAt: number;
  expiresAt: number | null;
}

export interface StoredSecretEntry {
  name: string;
  maskedValue: string;
  updatedAt: number;
  referencedBy: string[];
}

export interface WikiPageMeta {
  id: string;
  title: string;
  scope: string;
  tags: string[];
  sources: string[];
  pitch?: string;
  wordCount: number;
  linkCount: number;
  agentReadCount?: number;
  createdAt: string;
  updatedAt: string;
}

export interface WikiPage extends WikiPageMeta {
  content: string;
}

export interface CreateWikiPageRequest {
  title: string;
  content: string;
  scope?: string;
  tags?: string[];
  sources?: string[];
  pitch?: string;
}

export interface WikiTagCount {
  tag: string;
  count: number;
}

export interface WikiGraphNode {
  id: string;
  title: string;
  exists: boolean;
  wordCount: number;
  tags: string[];
  pitch?: string;
  scope: string;
}

export interface WikiGraphEdge {
  source: string;
  target: string;
  kind: 'link';
}

export interface WikiGraph {
  nodes: WikiGraphNode[];
  edges: WikiGraphEdge[];
}

export type GraphNodeKind = 'page' | 'tag';

export type AugmentedGraphNode = WikiGraphNode & {
  kind: GraphNodeKind;
  /** force-graph nodeVal (area-proportional size); computed by applyNodeSizing. */
  _val?: number;
};

export type AugmentedGraphEdge = Omit<WikiGraphEdge, 'kind'> & {
  kind: 'link' | 'tag';
};

export interface AugmentedWikiGraph {
  nodes: AugmentedGraphNode[];
  edges: AugmentedGraphEdge[];
}

// Pagination types
export interface PaginationState {
  limit: number;
  offset: number;
  total?: number;
}

export interface PaginatedResponse<T> {
  sessions: T[];
  count: number;
}

// WebSocket message types
export interface WsInitialMessage {
  type: 'initial';
  data: {
    beacons: Beacon[];
    agentLocations: AgentLocation[];
    sessions: BeaconSession[];
  };
}

export interface WsEventMessage {
  type: 'event';
  sessionId: string;
  eventType: string;
  payload?: unknown;
}

export interface WsPingMessage {
  type: 'ping';
}

export type WsMessage = WsInitialMessage | WsEventMessage | WsPingMessage;

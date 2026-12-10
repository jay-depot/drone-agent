/**
 * Shared state for the swarm plugin.
 *
 * The factory closure in index.ts creates a SwarmContext that bundles
 * all mutable state (maps, buffers, WebSocket, etc.) so that extracted
 * module functions can access and mutate it without closure capture.
 */

import type { SwarmFragmentStore } from './fragment-store.js';
import { createSwarmFragmentStore } from './fragment-store.js';
import type { SwarmInfoStore } from './swarm-info.js';
import { createSwarmInfoStore } from './swarm-info.js';
import type WebSocket from 'ws';
import type {
  DronePersonaDefinition,
  DronePluginRegistration,
  DroneSkillDefinition,
} from 'drone-core';
import type { DroneMacroDefinition, DroneMacrosCapability } from 'drone-core';

/** A single buffered conversation event awaiting push to the coordinator. */
export interface BufferedEvent {
  id: string;
  sessionId: string;
  correlationId?: string;
  type: string;
  payload?: string;
  metadata?: string;
  createdAt: number;
}

/** A pending WebSocket message received from another agent. */
export interface PendingMessage {
  id: string;
  fromAgentId: string;
  channel: string | null;
  body: unknown;
  receivedAt: number;
}

/** A queued outbound WebSocket message. */
export interface QueuedMessage {
  toAgentId?: string;
  toChannel?: string;
  body: string;
}

/**
 * All shared mutable state for the swarm plugin.
 *
 * Module functions receive this context and can read/write the
 * shared state without relying on closure capture.
 */
export interface SwarmContext {
  baseUrl: string;
  sessionId: string;
  registration: DronePluginRegistration;
  /** Pinned fetch for the beacon (TLS fingerprint verified). */
  fetch: typeof fetch;
  /** Expected beacon certificate fingerprint, when known. */
  expectedFingerprint?: string;
  beaconPersonas: Map<string, DronePersonaDefinition>;
  coordinatorPersonas: Map<string, DronePersonaDefinition>;
  beaconSkills: Map<string, DroneSkillDefinition>;
  coordinatorSkills: Map<string, DroneSkillDefinition>;
  beaconMacros: Map<string, DroneMacroDefinition>;
  coordinatorMacros: Map<string, DroneMacroDefinition>;
  /** The macros broker capability, when the macros plugin is enabled. */
  macrosCap?: DroneMacrosCapability;
  eventBuffer: BufferedEvent[];
  currentCorrelationId: string | null;
  ws: WebSocket | null;
  shuttingDown: boolean;
  wsReconnectAttempts: number;
  /** True when the host says this agent was spawned by the swarm. */
  interactive: boolean;
  /** Number of failed connect attempts since the last success. */
  connectRetryAttempts: number;
  /** Pending connect-retry timer, or null. */
  connectRetryTimer: NodeJS.Timeout | null;
  messageQueue: QueuedMessage[];
  pendingMessages: PendingMessage[];
  wsUrl: string;
  /**
   * Current fragment set from the beacon. Rendered into the system prompt
   * via the swarm.fragments.header/footer prompt fragments.
   */
  fragmentStore: SwarmFragmentStore;
  /** True once the first fragmentSync (or reconnect resync) has been applied. */
  fragmentsResynced: boolean;
  /**
   * Cached beacon identity + roster for the `# Swarm Status` fragment.
   * Refreshed out-of-band (plugin load, WS reconnect, slow interval).
   */
  swarmInfo: SwarmInfoStore;
  /**
   * Handlers registered for inbound agent-WebSocket frame types the swarm
   * plugin does not itself dispatch (e.g. the `extensions` plugin's
   * `injection` frames). Keyed by frame `type`; dispatched after the
   * built-in branches. The swarm plugin's WS seam exposes registration via
   * `DroneSwarmCapability.registerWsHandler`.
   */
  wsHandlers: Map<string, Set<(payload: unknown, raw: unknown) => void>>;
}

/**
 * Create a SwarmContext with default values.
 */
export function createSwarmContext(
  baseUrl: string,
  sessionId: string,
  registration: DronePluginRegistration,
  wsUrl: string,
  localAddress: string,
  fetchImpl: typeof fetch = fetch,
  expectedFingerprint?: string
): SwarmContext {
  return {
    baseUrl,
    sessionId,
    registration,
    fetch: fetchImpl,
    expectedFingerprint,
    beaconPersonas: new Map(),
    coordinatorPersonas: new Map(),
    beaconSkills: new Map(),
    coordinatorSkills: new Map(),
    beaconMacros: new Map(),
    coordinatorMacros: new Map(),
    eventBuffer: [],
    currentCorrelationId: null,
    ws: null,
    shuttingDown: false,
    wsReconnectAttempts: 0,
    interactive: false,
    connectRetryAttempts: 0,
    connectRetryTimer: null,
    messageQueue: [],
    pendingMessages: [],
    wsUrl,
    fragmentStore: createSwarmFragmentStore(),
    fragmentsResynced: false,
    swarmInfo: createSwarmInfoStore(localAddress),
    wsHandlers: new Map(),
  };
}

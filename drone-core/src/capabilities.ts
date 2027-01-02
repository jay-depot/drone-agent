// ── Search capability types ─────────────────────────────────────────

import type {
  DroneEmbeddingModelSpec,
  DroneEmbeddingTask,
} from './embedding-models.js';

/**
 * An embedding provider that generates vector embeddings for text.
 */
export type DroneEmbeddingProvider = {
  id: string;
  name: string;
  /** The model descriptor this provider implements. */
  spec: DroneEmbeddingModelSpec;
  /** Get the embedding vector for a text string. */
  getEmbedding(text: string): Promise<Float32Array>;
  /** Embed a search query, formatted the way the model expects. */
  embedQuery(
    text: string,
    opts?: { task?: DroneEmbeddingTask }
  ): Promise<Float32Array>;
  /** Embed a document, formatted the way the model expects. */
  embedDocument(text: string, opts?: { title?: string }): Promise<Float32Array>;
  /** Number of dimensions in the embedding vectors. */
  dimensions: number;
  /** Maximum number of tokens per chunk (for chunking). */
  maxTokens: number;
};

/**
 * Capability offered by the swarm plugin. Lets other plugins discover
 * the beacon URL and agent ID for proxying requests to the beacon.
 */
export type DroneSwarmCapability = {
  /** Get the base URL of the connected beacon. */
  getBeaconUrl(): string;
  /** Get the agent's session ID registered with the beacon. */
  getAgentId(): string;
  /**
   * Register a handler for an inbound agent-WebSocket frame type the swarm
   * plugin does not itself dispatch (e.g. the `extensions` plugin's
   * `injection` frames). Handlers are invoked for every frame whose `type`
   * matches; unknown built-in types fall through to registered handlers
   * before being logged. Returns an unsubscribe function.
   */
  registerWsHandler(
    type: string,
    handler: (payload: unknown, raw: unknown) => void
  ): () => void;
  /**
   * Send a raw frame to the beacon over the agent WebSocket.
   *
   * The outbound counterpart to {@link registerWsHandler}: lets a plugin
   * answer a push the swarm plugin does not itself understand (e.g. the
   * `extensions` plugin acknowledging an `injection` frame). Returns `false`
   * when the socket is not open, so a caller can treat an ack as
   * best-effort rather than throwing into a handler.
   */
  sendWsFrame(type: string, payload: unknown): boolean;
};

/**
 * Capability offered by the swarm plugin for recreating an old swarm
 * session's context into the current session at startup (the
 * `--swarm.session-import` resume path).
 */
export type DroneSessionImportCapability = {
  runImport: (sessionId: string) => Promise<{ ok: boolean; summary: string }>;
};

/**
 * Capability offered by the checkpoint plugin for restoring a named
 * checkpoint at startup (the `--checkpoint.restore <name>` path).
 */
export type DroneCheckpointCapability = {
  runStartupRestore: () => Promise<{ ok: boolean; summary: string }>;
};

/**
 * Result of a semantic search operation.
 */
export type SearchResult = {
  filePath: string;
  chunkIndex: number;
  text: string;
  score: number;
};

/**
 * Result of an indexing operation.
 */
export type IndexResult = {
  filesIndexed: number;
  filesSkipped: number;
  filesRemoved: number;
  chunksCreated: number;
};

// ── Capability types ───────────────────────────────────────────────

import type { DroneReasoningLevel } from './config-types.js';
import type {
  DroneAgentConfig,
  PartialDroneAgentConfig,
} from './config-types.js';
import type { DroneSkillDefinition } from './skill-types.js';
import type {
  DroneSkillProvider,
  DroneRecallEnhancer,
  DroneSkillWriter,
  DroneOwnedSkillWriter,
  DroneLlmProvider,
  DroneLlmProviderRegistration,
  DroneMacroProvider,
} from './provider-types.js';
import type { DroneMacroDefinition } from './macro-types.js';
import type { LlmProtocolDriver } from './provider-config-types.js';
import type { DroneImageContent, DroneLlmUsage } from './session-types.js';

// ── Config capability ──────────────────────────────────────────────

/**
 * A config injector that provides config values as an underlay.
 * Lower priority = runs first (underlay), higher priority = runs last (overlay).
 * Since beacon config is an underlay, it should have a lower priority than
 * the agent's local config (which wins for conflicts under "most local wins").
 */
export type DroneConfigInjector = {
  /** Unique identifier for this injector (e.g. 'beacon', 'coordinator'). */
  id: string;
  /**
   * Priority value. Lower number = runs first = underlay.
   * Recommended: coordinator=50, beacon=75, agent=100.
   */
  precedence: number;
  /**
   * Inject config values that will be merged as underlay. The value must be
   * a NESTED partial config: applyAgentConfigLayer has no dotted-key
   * semantics, so producers of flat dotted-key rows (e.g. the beacon's
   * config store) must normalize them before returning. `${VAR}` template
   * resolution is each injector's own concern (the beacon injector resolves
   * templates against the agent process env at apply time); applyAgentConfigLayer
   * does no interpolation.
   */
  inject: () => Promise<PartialDroneAgentConfig>;
};

/**
 * Capability offered by the config system. Lets plugins register
 * config injectors that provide defaults (underlay) for the agent config.
 */
export type DroneConfigCapability = {
  /** Register a config injector. */
  registerInjector: (injector: DroneConfigInjector) => void;
  /** Unregister a config injector by id. */
  unregisterInjector: (injectorId: string) => void;
  /** Get all registered injectors sorted by precedence. */
  getInjectors: () => DroneConfigInjector[];
  /**
   * Rebuild the config by calling all injectors and merging results.
   * Returns the merged config.
   */
  rebuild: () => Promise<DroneAgentConfig>;
  /**
   * Apply a partial config to the LIVE shared config object in place — the
   * same allowlisted sections rebuild() touches (providers, llm, compaction,
   * session) — then fire onLayersChanged subscribers so the llm broker and
   * budget service observe it immediately. Reads and writes no disk.
   */
  applyLive: (partial: PartialDroneAgentConfig) => void;
  /**
   * Subscribe to config-layer changes. The callback fires at the end of
   * every rebuild(); subscribers decide for themselves whether the new
   * layers differ from what they last saw (e.g. a fingerprint check), so
   * no-op rebuilds cost them nothing. Returns an unsubscribe function.
   */
  onLayersChanged?: (cb: () => void) => () => void;
};

// ── Skills capability ───────────────────────────────────────────────

/**
 * Capability offered by the skills broker plugin. Lets other plugins
 * query skills, manage providers, and register recall enhancers.
 */
export type DroneSkillsCapability = {
  getSkills: () => DroneSkillDefinition[];
  getSkill: (id: string) => DroneSkillDefinition | undefined;
  /** Render a skill body with recall enhancers applied (same path as skills__recall). */
  renderSkillBody: (id: string) => Promise<string | undefined>;
  reloadSkills: () => Promise<void>;
  registerProvider: (provider: DroneSkillProvider) => void;
  unregisterProvider: (providerId: string) => void;
  /** Register a skill writer. Writers are sorted by precedence (ascending). */
  registerWriter: (writer: DroneSkillWriter) => void;
  /** Unregister a skill writer by id. */
  unregisterWriter: (writerId: string) => void;
  /** Get all registered skill writers, sorted by precedence. */
  getWriters: () => DroneSkillWriter[];
  /** Register a persona-owned skill writer. Sorted by precedence (ascending). */
  registerOwnedWriter: (writer: DroneOwnedSkillWriter) => void;
  /** Unregister a persona-owned skill writer by id. */
  unregisterOwnedWriter: (writerId: string) => void;
  /** Get all registered owned-skill writers, sorted by precedence. */
  getOwnedWriters: () => DroneOwnedSkillWriter[];
  /** Register a callback that can enhance skill recall results. */
  onRecall: (enhancer: DroneRecallEnhancer) => void;
};

// ── LLM capability ─────────────────────────────────────────────────

/**
 * A resolved model-role binding: a ready-to-call provider (broker-enriched,
 * same parameter/metadata path as the active provider), its id, and the model
 * local id. `reasoningLevel` is present only when the role resolved to a
 * non-active selection with a configured level; the active-selection fallback
 * omits it so callers preserve today's exact behavior.
 */
export type DroneResolvedModelRole = {
  provider: DroneLlmProvider;
  providerId: string;
  model: string;
  reasoningLevel?: DroneReasoningLevel;
};

/**
 * Capability offered by the LLM broker plugin. Lets other plugins and
 * the host resolve the active LLM provider and manage model selection.
 */
/**
 * One provider-reported usage event in the broker's session-lifetime
 * ledger. Recorded per successful chat call, tagged with the broker path
 * that produced it ('main', the model-role name, or 'image_describer').
 */
export type DroneLlmUsageLedgerEntry = {
  providerId: string;
  model: string;
  role?: string;
  usage: DroneLlmUsage;
  /** Date.now() at recording time. */
  at: number;
};

export type DroneLlmCapability = {
  /** Get the active DroneLlmProvider implementation. */
  getActiveProvider: () => DroneLlmProvider;
  /**
   * Resolve a named model role (e.g. 'summarizer') to a ready-to-call
   * provider/model pair, per `llm.modelRoles`. Stateless: never mutates the
   * active selection and emits no events. Falls back to the active selection
   * (with a one-time-per-role warning) when the role is unset, unknown, or
   * references a provider that is not instantiated.
   */
  resolveModelForRole: (role: string) => DroneResolvedModelRole;
  /**
   * Register a protocol driver factory. The broker instantiates one
   * provider per matching `config.providers` entry using these drivers.
   */
  registerDriver: (driver: LlmProtocolDriver) => void;
  /** Get the id of the active provider (e.g. 'ollama', 'openrouter'). */
  getActiveProviderId: () => string;
  /** List all registered provider ids in precedence order. */
  getAvailableProviders: () => Array<{ id: string; precedence: number }>;
  /** Activate a provider by id and switch to its default model. */
  activateProvider: (providerId: string) => void;
  /** Get the currently selected model name. */
  getModel: () => string;
  /** Full canonical identity of the active selection: `<providerId>/<modelLocalId>`. */
  getActiveModelFullId: () => string;
  /** Set the currently selected model name. */
  setModel: (model: string) => void;
  /** Get the current reasoning level, or undefined for provider default. */
  getReasoningLevel: () => DroneReasoningLevel | undefined;
  /** Set the reasoning level for the current session. */
  setReasoningLevel: (level: DroneReasoningLevel | undefined) => void;
  /** List available models from the active provider. */
  listModels: () => Promise<string[]>;
  /** Check whether a specific model supports vision. */
  hasVision?: (model: string) => boolean | Promise<boolean>;
  /**
   * Describe images that lack descriptions, using the `image_describer` model
   * (or a vision-capable fallback). Returns images with `description` filled;
   * skips already-described images. Fails open: on describer failure or when
   * no vision-capable model is available, images are returned unchanged.
   */
  describeImages: (images: DroneImageContent[]) => Promise<DroneImageContent[]>;
  /**
   * Session-lifetime ledger of provider-reported usage: one entry per
   * successful broker-routed chat call (main rounds, model roles, the
   * image describer). Cleared on session clear. Returns a readonly view —
   * callers must not mutate the ledger.
   */
  getUsageLedger: () => readonly DroneLlmUsageLedgerEntry[];
  /** Register a provider. Providers are sorted by precedence (ascending). */
  registerProvider: (registration: DroneLlmProviderRegistration) => void;
  /** Unregister a provider by id. */
  unregisterProvider: (providerId: string) => void;
};

// ── Self-improvement types ──────────────────────────────────────────

/**
 * A single principle entry stored in a principles JSON file.
 * Principles are derived from patterns found in insights.
 */
export type DronePrincipleEntry = {
  /** The principle text. */
  principle: string;
  /** Optional description of where this principle came from. */
  source?: string;
  /** ISO-8601 timestamp of when this principle was created. */
  createdAt: string;
};

/**
 * Capability offered by the self-improvement plugin. Lets other plugins
 * (e.g. skills) read principles without coupling to the file system.
 */
export type DronePrinciplesCapability = {
  /** Get all principles for a given target type and id. */
  getPrinciples: (
    targetType: string,
    targetId: string
  ) => Promise<DronePrincipleEntry[]>;
};

// ── Insight/Principle storage engine types ────────────────────────────

/**
 * A single insight entry stored in an insights file or table.
 */
export type DroneInsightEntry = {
  /** ISO-8601 timestamp of when this insight was recorded. */
  timestamp: string;
  /** The insight text (1-3 sentence observation). */
  insight: string;
  /** ISO-8601 timestamp of the last time this insight was examined (e.g. by the promotion process). Undefined = never examined. */
  lastExamined?: string;
};

/**
 * Storage engine for insights, registered by identity asset providers.
 * File-based providers (project/user) read/write local JSON files.
 * HTTP providers (swarm) proxy to beacon/coordinator endpoints.
 */
export type DroneInsightStorageEngine = {
  /** Provider ID that owns this storage engine (e.g. 'persona-provider-project'). */
  providerId: string;
  /** Record an insight for a target. */
  recordInsight: (
    targetType: string,
    targetId: string,
    insight: string
  ) => Promise<{ ok: boolean; entryCount: number }>;
  /** List all insight files/entries for a target type, optionally filtered by targetId. */
  listInsights: (
    targetType: string,
    targetId?: string
  ) => Promise<
    Array<{
      targetType: string;
      targetId: string;
      entryCount: number;
      lastTimestamp?: string;
    }>
  >;
  /** Read all insights for a specific target. */
  readInsights: (
    targetType: string,
    targetId: string
  ) => Promise<DroneInsightEntry[]>;
  /** Mark all insights for a target as examined "as of now". */
  markInsightsExamined: (
    targetType: string,
    targetId: string
  ) => Promise<{ ok: boolean; markedCount: number }>;
};

/**
 * Storage engine for principles, registered by identity asset providers.
 */
export type DronePrincipleStorageEngine = {
  /** Provider ID that owns this storage engine. */
  providerId: string;
  /** Store a principle for a target. */
  storePrinciple: (
    targetType: string,
    targetId: string,
    principle: string,
    source?: string
  ) => Promise<{ ok: boolean; principleCount: number }>;
  /** List all principle files/entries for a target type, optionally filtered by targetId. */
  listPrinciples: (
    targetType: string,
    targetId?: string
  ) => Promise<
    Array<{ targetType: string; targetId: string; principleCount: number }>
  >;
  /** Read all principles for a specific target. */
  readPrinciples: (
    targetType: string,
    targetId: string
  ) => Promise<DronePrincipleEntry[]>;
  /** Delete a principle by index for a target. */
  deletePrinciple: (
    targetType: string,
    targetId: string,
    index: number
  ) => Promise<{ ok: boolean; remainingCount: number }>;
};

/**
 * Capability offered by the self-improvement broker plugin.
 * Lets other plugins register storage engines and query principles.
 */
export type DroneSelfImprovementCapability = {
  /** Register a storage engine for insights. */
  registerInsightEngine: (engine: DroneInsightStorageEngine) => void;
  /** Unregister a storage engine by provider ID. */
  unregisterInsightEngine: (providerId: string) => void;
  /** Register a storage engine for principles. */
  registerPrincipleEngine: (engine: DronePrincipleStorageEngine) => void;
  /** Unregister a principle storage engine by provider ID. */
  unregisterPrincipleEngine: (providerId: string) => void;
  /** Get all principles for a given target type and id (aggregated from all engines). */
  getPrinciples: (
    targetType: string,
    targetId: string
  ) => Promise<DronePrincipleEntry[]>;
};

// ── Macros capability ───────────────────────────────────────────────

/**
 * Capability offered by the macros broker plugin. Lets other plugins
 * register macro providers (e.g. the swarm plugin) and reload them.
 */
export type DroneMacrosCapability = {
  getMacros: () => DroneMacroDefinition[];
  getMacro: (command: string) => DroneMacroDefinition | undefined;
  /** Reload every provider, then re-register the slash commands. */
  reloadMacros: () => Promise<void>;
  registerProvider: (provider: DroneMacroProvider) => void;
  unregisterProvider: (providerId: string) => void;
};

// ── Cron capability ─────────────────────────────────────────────────

/**
 * One crontab entry, keyed by a marker comment line. The marker makes the
 * entry idempotent: a repeated ensure replaces the line under the marker
 * instead of appending a duplicate.
 */
export type DroneCronEntry = { marker: string; line: string };

/**
 * Capability offered by the cron plugin. Lets other plugins read and edit
 * the current user's crontab without a shell.
 */
export type DroneCronCapability = {
  readCrontab: () => Promise<string[]>;
  hasEntry: (marker: string) => Promise<boolean>;
  ensureEntry: (entry: DroneCronEntry) => Promise<void>;
  removeEntry: (marker: string) => Promise<void>;
};

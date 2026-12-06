// ── Provider types for skill/persona/llm broker architecture ───────

import type { DroneReasoningLevel } from './config-types.js';
import type { DroneMacroDefinition } from './macro-types.js';

/**
 * A provider of macros registered with the macros broker plugin.
 * Providers are sorted by precedence (ascending); lower number = higher priority.
 */
export type DroneMacroProvider = {
  /** Unique id for this provider (e.g. 'macro-provider-project'). */
  id: string;
  /** Precedence value. Lower number = higher priority. */
  precedence: number;
  /** Get all macros from this provider. */
  getMacros: () => DroneMacroDefinition[];
  /** Get a single macro by command (with leading slash), or undefined. */
  getMacro: (command: string) => DroneMacroDefinition | undefined;
  /** Reload macros from source (disk, network, etc.). */
  reloadMacros: () => Promise<void>;
};

/**
 * A writer for personas, registered by persona provider plugins.
 * The persona broker aggregates these and exposes them via its capability.
 */
export type DronePersonaWriter = {
  /** Unique id for this writer (e.g. 'persona-provider-project'). */
  id: string;
  /** The scope this writer targets (project, user, beacon, coordinator). */
  scope: 'project' | 'user' | 'beacon' | 'coordinator';
  /** Human-readable label for UI choices (e.g. 'Project (./.drone-agent/personas/)'). */
  label: string;
  /** Check if a persona with this id already exists at the target location. */
  exists: (id: string) => Promise<boolean>;
  /** Write a persona .md file to the target location. Returns the file path. */
  writePersona: (id: string, content: string) => Promise<{ filePath: string }>;
};

/**
 * A writer for skills, registered by skill provider plugins.
 * The skills broker aggregates these and exposes them via its capability.
 */
export type DroneSkillWriter = {
  /** Unique id for this writer (e.g. 'skill-provider-project'). */
  id: string;
  /** The scope this writer targets (project, user, beacon, coordinator). */
  scope: 'project' | 'user' | 'beacon' | 'coordinator';
  /** Human-readable label for UI choices (e.g. 'Project (./.drone-agent/skills/)'). */
  label: string;
  /** Check if a skill with this id already exists at the target location. */
  exists: (id: string) => Promise<boolean>;
  /** Write a skill .md file to the target location. Returns the file path. */
  writeSkill: (id: string, content: string) => Promise<{ filePath: string }>;
};
/**
 * A writer for persona-owned skills. Unlike `DroneSkillWriter`, a single
 * instance serves every owner at its scope: the owner is an argument, and the
 * target location is derived from the owner (the skill inherits the owner's
 * scope). Registered once per scope; safe across persona reloads.
 */
export type DroneOwnedSkillWriter = {
  /** Unique id for this writer (e.g. 'persona-owned-skills-project'). */
  id: string;
  /** The scope whose personas this writer can serve. */
  scope: 'project' | 'user' | 'beacon' | 'coordinator';
  /** Human-readable label for the owner picker for a given persona. */
  labelFor: (personaId: string) => string;
  /** Check whether `personaId` already owns a skill with this id. */
  exists: (personaId: string, id: string) => Promise<boolean>;
  /** Write a skill .md file owned by `personaId`. Returns the location. */
  writeSkill: (
    personaId: string,
    id: string,
    content: string
  ) => Promise<{ filePath: string }>;
};

import type { DroneSkillDefinition } from './skill-types.js';
import type { DronePersonaDefinition } from './persona-types.js';
import type {
  DroneChatMessage,
  DroneToolDescriptor,
  DroneContextWindowInfo,
  DroneChatResponse,
} from './session-types.js';

/**
 * A provider of skills registered with the skills broker plugin.
 * Providers are sorted by precedence (ascending); lower number = higher priority.
 */
export type DroneSkillProvider = {
  /** Unique id for this provider (e.g. 'skill-provider-project'). */
  id: string;
  /** Precedence value. Lower number = higher priority. */
  precedence: number;
  /** Get all skills from this provider. */
  getSkills: () => DroneSkillDefinition[];
  /** Get a single skill by id, or undefined. */
  getSkill: (id: string) => DroneSkillDefinition | undefined;
  /** Reload skills from source (disk, network, etc.). */
  reloadSkills: () => Promise<void>;
};

/**
 * Callback invoked after a skill is recalled. Receives the skill id and
 * the current body text. Returns a modified body (or the original).
 */
export type DroneRecallEnhancer = (id: string, body: string) => Promise<string>;

/**
 * A provider of personas registered with the persona broker plugin.
 * Providers are sorted by precedence (ascending); lower number = higher priority.
 */
export type DronePersonaProvider = {
  /** Unique id for this provider (e.g. 'persona-provider-project'). */
  id: string;
  /** Precedence value. Lower number = higher priority. */
  precedence: number;
  /** Get all personas from this provider. */
  getPersonas: () => DronePersonaDefinition[];
  /** Get a single persona by id, or undefined. */
  getPersona: (id: string) => DronePersonaDefinition | undefined;
  /** Reload personas from source (disk, network, etc.). */
  reloadPersonas: () => Promise<void>;
};

/**
 * Input to DroneLlmProvider.chat(). The leading fields are the stable wire
 * contract; the trailing optional fields are broker-enriched additions
 * (parameters/extra passthrough, resolved metadata) that drivers may
 * consume but existing providers can ignore.
 */
export type DroneChatRequest = {
  model: string;
  messages: DroneChatMessage[];
  tools?: DroneToolDescriptor[];
  reasoningLevel?: DroneReasoningLevel;
  debug?: boolean;
  /** Effective sampling parameters (provider ⊕ model shallow merge). */
  parameters?: Record<string, unknown>;
  /** Silent raw passthrough bag merged into native request payloads. */
  extra?: Record<string, unknown>;
  /** Resolved max output tokens for this model. */
  maxOutputTokens?: number;
  /** Resolved vision capability for this model. */
  hasVision?: boolean;
  /**
   * Abort signal for the in-flight request. Optional and additive.
   * The conversation service aborts it when the host cancels the turn.
   */
  signal?: AbortSignal;
  /**
   * Incremental stream sink. Optional and additive. A driver calls it for
   * each reasoning or content increment. A driver that does not stream
   * simply never calls it.
   */
  onDelta?: (delta: DroneStreamDelta) => void;
};

/** One incremental stream item from a provider driver. */
export type DroneStreamDelta =
  | { channel: 'reasoning'; text: string }
  | { channel: 'content'; text: string };

export type DroneLlmProvider = {
  chat: (input: DroneChatRequest) => Promise<DroneChatResponse>;
  /**
   * Probe the provider for a model's context window. The trailing optional
   * fields (`parameters`, `extra`) are broker-forwarded effective request
   * values — identical to what the next chat() will send — so drivers whose
   * wire protocol constrains the window (e.g. ollama's num_ctx) can resolve
   * the enforced size. Additive: existing providers may ignore them.
   */
  getContextWindowInfo?: (input: {
    model: string;
    parameters?: Record<string, unknown>;
    extra?: Record<string, unknown>;
  }) => Promise<DroneContextWindowInfo | null>;
  supportsImagesInToolResults?: boolean;
};

// ── LLM provider broker types ───────────────────────────────────────
/**
 * Registration for an LLM provider plugin (e.g. ollama, openrouter).
 * Providers are sorted by precedence (ascending); lower number = higher priority.
 */
export type DroneLlmProviderRegistration = {
  /** Unique id for this provider (e.g. 'ollama', 'openrouter'). */
  id: string;
  /** Precedence value. Lower number = higher priority. */
  /**
   * @deprecated Legacy registration path retained for the migration window.
   * Protocol plugins now register drivers via DroneLlmCapability.registerDriver.
   */
  precedence: number;
  /** Get the DroneLlmProvider implementation. */
  getProvider: () => DroneLlmProvider;
  /** List available model identifiers. */
  listModels: () => Promise<string[]>;
  /** The default model to use when this provider is activated. */
  getDefaultModel: () => string;
  hasVision?: (model: string) => boolean | Promise<boolean>;
};

export type { LlmProtocolDriver as DroneLlmProtocolDriver } from './provider-config-types.js';

/**
 * Structured error thrown by LLM providers/drivers when a chat() call fails.
 * The conversation service classifies these into a retry policy:
 *   - T1  bounded silent auto-retry on transient HTTP statuses
 *   - T2  prompt the user to retry on most other HTTP statuses
 *   - T3  fail fast on transport errors (no status)
 *
 * Thrown (not returned) so that a failure in the retry/prompt handling
 * surfaces as an uncaught error rather than silently swallowing the failure.
 */
export class DroneLlmError extends Error {
  /** HTTP status code when the failure was an HTTP error. */
  status?: number;
  /** Parsed Retry-After delay in milliseconds, if the server supplied one. */
  retryAfterMs?: number;
  /** Whether this error is considered transient and safe to auto-retry. */
  readonly retryable: boolean;
  /** The provider id (e.g. 'openai', 'ollama') that raised the error. */
  providerId?: string;
  /** Optional raw response body from the failed request. */
  body?: string;

  constructor(
    message: string,
    opts: {
      status?: number;
      retryAfterMs?: number;
      retryable: boolean;
      providerId?: string;
      body?: string;
    } = { retryable: false }
  ) {
    super(message);
    this.name = 'DroneLlmError';
    this.status = opts.status;
    this.retryAfterMs = opts.retryAfterMs;
    this.retryable = opts.retryable;
    this.providerId = opts.providerId;
    this.body = opts.body;
  }
}

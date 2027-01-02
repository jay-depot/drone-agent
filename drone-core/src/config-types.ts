// ── Search config types ─────────────────────────────────────────────

export type DroneSearchPath = {
  path: string;
  /**
   * When true, this folder's workspace-file semantic index becomes an
   * additional candidate source for the swarm-memory RAG (`swarm.memory`).
   * File hits compete with wiki entries for the same `swarm.memory.topK`
   * slots — no extra slots are reserved. Requires the `search` plugin to be
   * enabled (it performs the beacon registration). Default false.
   */
  ragSource?: boolean;
  /**
   * Intended future functionality — not yet honored. `.git` and `node_modules`
   * are always excluded from indexing regardless of this flag.
   */
  includeHidden?: boolean;
  /**
   * Intended future functionality — not yet honored. `.git` and `node_modules`
   * are always excluded from indexing regardless of this flag.
   */
  includeNodeModules?: boolean;
  /**
   * Glob patterns (matched with `minimatch`) applied to each file path
   * relative to this search root. Files matching any pattern are excluded
   * from semantic search results. Applied at query time, so changes take
   * effect immediately without reindexing.
   */
  exclude?: string[];
};

export type DroneSearchConfig = {
  enabled: boolean;
  paths: DroneSearchPath[];
};

export type DroneFileConfig = {
  /** Maximum number of matches returned by file__glob. Default 500. */
  globMaxResults: number;
  /** Maximum number of entries returned by file__list. Default 500. */
  listMaxResults: number;
};
import { deepMerge, type MergeSpec } from './deep-merge.js';

import type { DroneProviderConfig } from './provider-config-types.js';

// ── Precedence constants for skill/persona/provider plugins ──────────
/** Precedence for swarm-level providers (highest priority — lowest number). */
export const PRECEDENCE_SWARM = 5000;
/** Precedence for coordinator-level providers. */
export const PRECEDENCE_COORDINATOR = 4000;
/** Precedence for user-level providers. */
export const PRECEDENCE_USER = 3000;
/** Precedence for skills owned by a user-level persona. */
export const PRECEDENCE_PERSONA_USER = 2500;
/** Precedence for project-level providers. */
export const PRECEDENCE_PROJECT = 2000;
/** Precedence for skills owned by a project-level persona. */
export const PRECEDENCE_PERSONA_PROJECT = 1500;
/** Precedence for LLM provider plugins (e.g. ollama, openrouter). */
export const PRECEDENCE_LLM_PROVIDER = 1000;

// ── Config types ────────────────────────────────────────────────────

export type DronePluginDependency = {
  id: string;
  version?: string;
  /** When true, the plugin can still load if this dependency is missing or disabled. */
  optional?: boolean;
};

export type DronePluginMetadata = {
  id: string;
  name: string;
  version: string;
  description: string;
  required?: boolean;
  defaultEnabled?: boolean;
  dependencies?: DronePluginDependency[];
};

export type DroneReasoningLevel = 'off' | 'low' | 'medium' | 'high' | 'max';

export type DroneOllamaConfig = {
  host: string;
  model: string;
  reasoningLevel?: DroneReasoningLevel;
  hasVision?: boolean;
};

export type DroneLlmConfig = {
  /** The id of the active LLM provider plugin (e.g. 'ollama', 'openrouter'). */
  provider: string;
  /**
   * Canonical selected model identity `<providerId>/<modelLocalId>`.
   * Migration seeds this from the legacy sections; selection UX persists
   * here. When absent the broker falls back to the first provider's default.
   */
  active?: string;
  reasoningLevel?: DroneReasoningLevel;
  /**
   * Role-name → canonical `<providerId>/<modelLocalId>` selection, used by
   * built-in plugins that make their own LLM calls (compaction's summarizer,
   * persona-creation wizard, MCP server-description generator). Unset roles
   * fall back to the active selection. Banned at project scope (project files
   * may not pin role models that reference providers absent in that environment).
   */
  modelRoles?: Record<string, string>;
  /** Stream reasoning and response text to the host. Default true. */
  streaming?: boolean;
};

export type DroneOpenRouterModelConfig = {
  id: string;
  contextWindow: number;
  hasVision?: boolean;
};

export type DroneOpenRouterConfig = {
  apiKey: string;
  defaultModel: string;
  reasoningLevel?: DroneReasoningLevel;
  baseUrl: string;
  models: DroneOpenRouterModelConfig[];
};

export type DroneOpenAiModelConfig = {
  id: string;
  contextWindow: number;
};

export type DroneOpenAiConfig = {
  apiKey: string;
  defaultModel: string;
  baseUrl: string;
  orgId?: string;
  models: DroneOpenAiModelConfig[];
};

export type DroneAnthropicModelConfig = {
  id: string;
  contextWindow: number;
};

export type DroneAnthropicConfig = {
  apiKey: string;
  defaultModel: string;
  baseUrl: string;
  apiVersion: string;
  models: DroneAnthropicModelConfig[];
};

export type DroneSessionConfig = {
  contextWindowTokens: number;
  responseReserveTokens: number;
  /**
   * Maximum number of model round-trips (each round-trip may include one or
   * more tool calls) before the conversation loop aborts with a "tool call
   * depth exceeded" error. Default is 50; the older hard-coded value was 8.
   *
   * This is a safety net against runaway loops, not a meaningful budget —
   * 50 round-trips at typical ollama latency is roughly a few minutes of
   * wall-clock time, and most well-formed agent tasks complete in 3-10.
   */
  maxToolIterations: number;
  /**
   * When true, the host prompts the user to continue when the tool
   * iteration limit is reached, instead of aborting with a hard error.
   * The user can choose to continue (resets the counter) or stop.
   * Defaults to false (hard error).
   */
  promptOnToolIterationLimit?: boolean;
  /**
   * Maximum size in bytes for images read via file__read_image or returned
   * from MCP tools. Images exceeding this size will be rejected.
   * Default is 20MB (20 * 1024 * 1024).
   */
  maxImageSizeBytes?: number;
  /**
   * Maximum number of images that may attach to a single tool-result message.
   * Images beyond this count are dropped (kept-first-N) and a marker is
   * appended to the result content telling the model how to retrieve the rest.
   * Default is 20.
   */
  maxImagesPerMessage?: number;
  /**
   * When true (default), the engine discloses tools that were mounted earlier
   * in the session but are no longer available, via a footer prompt fragment.
   * Set false to silence the disclosure entirely.
   */
  announceToolRemovals?: boolean;
  /**
   * When true (default), a user turn whose first word matches a registered
   * slash-command name queues a one-shot advisory reminder telling the model
   * the user may have forgotten the leading "/". Set false to silence it.
   */
  announceSlashCommandHints?: boolean;
  /**
   * Maximum percentage of the context window that a single tool result
   * may consume. Results exceeding this threshold are truncated with a
   * note indicating the original size. Set to 0 to disable.
   * Default is 15.
   */
  maxToolResultTokensPercent?: number;
  /**
   * Maximum percentage of the context window that one batch of parallel tool
   * results may consume. Results past this budget are omitted with a marker.
   * Set to 0 to disable. Default is 30.
   */
  maxToolBatchTokensPercent?: number;
  /** Guardrail thresholds for broken responses, reasoning-only responses, and identical tool calls. */
  guardrail: DroneGuardrailConfig;
  /** Unified retry/classification policy for LLM chat() failures. */
  retry: DroneSessionRetryConfig;
  /**
   * Maximum time (ms) the shutdown watchdog allows onShutdown hooks to run
   * before forcing exit. Default 30000.
   */
  shutdownTimeoutMs?: number;
};

/**
 * Bounded retry policy for LLM chat() failures, applied by the conversation
 * service. Tiered classification:
 *   - T1  bounded silent auto-retry on transient HTTP statuses
 *   - T2  prompt the user to retry on most other HTTP statuses
 *   - T3  fail fast on transport errors
 * All fields optional to match the config schema (users override only what
 * they care about); the resolved config always populates all defaults.
 */
export type DroneSessionRetryConfig = {
  /** Max silent auto-retries on transient statuses (429/5xx). Default 3. */
  maxRetries?: number;
  /** Cap (ms) on a single silent wait; beyond → prompt. Default 30000. */
  maxWaitMs?: number;
  /** When true, prompt the user to retry on non-transient HTTP statuses. */
  promptOnError?: boolean;
  /** Exponential backoff base delay in ms. Default 1000. */
  backoffBaseMs?: number;
  /** Exponential backoff multiplier. Default 2. */
  backoffFactor?: number;
};

/** Threshold values are optional to match the config schema, which lets users
 * override a single field (e.g. only `hintAfter`). The resolved config always
 * populates both via defaults. */
export type DroneGuardrailThresholdConfig = {
  /** Number of retries with identical context before injecting a hint. */
  hintAfter?: number;
  /** Number of retries with the hint before the hard-limit prompt. */
  maxHints?: number;
};

/** Whether the parallel duplicate tool-call dedup guardrail is active. */
export type DroneToolCallDedupConfig = {
  enabled?: boolean;
};

/** Guardrail thresholds. Fields are optional to match the config schema, which
 * lets users override only the thresholds they care about. The resolved config
 * (createDefaultAgentConfig + layer merge) always populates all defaults. */
export type DroneGuardrailConfig = {
  brokenResponses?: DroneGuardrailThresholdConfig;
  reasoningOnlyResponses?: DroneGuardrailThresholdConfig;
  identicalToolCalls?: DroneGuardrailThresholdConfig;
  deduplicateToolCalls?: DroneToolCallDedupConfig;
};

export type DroneCompactionStrategy = 'summary-drop';

export type DroneCompactionConfig = {
  enabled: boolean;
  strategy: DroneCompactionStrategy;
  softThresholdPercent: number;
  slicePercent: number;
  minTurnsToCompact: number;
  summaryMaxTokens: number;
  summaryBudgetPercent: number;
  /**
   * Lead margin (percentage points) before the compaction soft threshold at
   * which the one-shot pre-compaction nudge fires. The nudge band is
   * `[softThresholdPercent - nudgeMarginPercent, softThresholdPercent]`.
   */
  nudgeMarginPercent: number;
};

export type DroneMemoryConfig = {
  enabled: boolean;
};

export type DroneWakelockConfig = {
  enabled: boolean;
};

export type DroneCheckpointConfig = {
  /** Write an `auto-end-*` checkpoint when a session ends (clear or shutdown). */
  autoOnSessionEnd: boolean;
  /** Write an `auto-round-*` checkpoint after each completed round. */
  autoOnRoundComplete: boolean;
};

export type DroneHerdrConfig = {
  /** Master toggle for reporting agent state to the Herdr terminal multiplexer. */
  enabled: boolean;
  /** argv[0] of the Herdr resume command; must be a plain name on PATH. */
  resumeCommand: string;
  /** Herdr `--agent` label (the name shown in the Herdr sidebar). */
  agentLabel: string;
};

export type DroneLogConfig = {
  enabled: boolean;
};

export type DroneTerminalConfig = {
  enabled: boolean;
  maxActiveSessions: number;
  defaultShell: string;
  defaultCols: number;
  defaultRows: number;
};

export type DronePromptFileConfig = {
  enabled: boolean;
  files: string[];
};

export type DroneKnowledgeSyncConfig = {
  enabled?: boolean;
  pushInsights?: boolean;
  pullOnStartup?: boolean;
  pullIntervalMinutes?: number;
};

/**
 * Configuration for the `/swarm-session import` command, which recreates
 * the context of an old swarm session into the current session.
 */
export type DroneSessionImportConfig = {
  /** Maximum number of chunks the imported session is split into. */
  maxChunks?: number;
  /**
   * Per-chunk token budget as a percentage of the resolved context window.
   * Larger models (bigger context windows) get more detailed summaries.
   */
  chunkTokenBudgetPercent?: number;
};

export type DroneSwarmConfig = {
  knowledgeSync?: DroneKnowledgeSyncConfig;
  sessionImport?: DroneSessionImportConfig;
  /**
   * Proactive swarm-memory retrieval (query-aware wiki injection). When
   * enabled, the agent's system prompt gains a "# Swarm Memory (wiki)"
   * fragment listing wiki entries semantically relevant to the current
   * conversation, with on-demand recall via the wiki tools.
   */
  memory?: DroneSwarmMemoryConfig;
  /** Hostname of the drone-beacon instance for swarm operations. */
  beaconHost?: string;
  /** Port of the drone-beacon instance for swarm operations. */
  beaconPort?: number;
  /** Whether to use HTTPS when connecting to the beacon. */
  beaconUseHttps?: boolean;
  /** Path to the beacon's TLS certificate, used to pin it when the beacon is local. */
  beaconCertPath?: string;
  /** Optional session ID override for this agent. */
  sessionId?: string;
};

export type DroneTuiConfig = {
  syntaxHighlighting: {
    colors: Record<string, string>;
    codeBackground?: string;
  };
};

export type DroneLspSpawnServerConfig = {
  transport?: 'stdio';
  language?: string;
  command: string;
  args?: string[];
  fileExtensions?: string[];
  rootPatterns?: string[];
  /**
   * When true, the LSP plugin will attempt to download a pinned copy of the
   * server into a per-user cache and invoke it via Node if `command`
   * isn't on PATH. Defaults to the top-level `lsp.autoInstall` value
   * (true). When false, the plugin never auto-installs — only
   * user-installed servers are used.
   */
  autoInstall?: boolean;
};

export type DroneLspExternalServerConfig = {
  transport: 'tcp';
  language?: string;
  host: string;
  port: number;
  fileExtensions?: string[];
  rootPatterns?: string[];
};

export type DroneLspServerConfig =
  DroneLspSpawnServerConfig | DroneLspExternalServerConfig;

export type DroneLspConfig = {
  enabled: boolean;
  diagnosticTokenBudget: number;
  requestTimeoutMs: number;
  preferExternal: boolean;
  /**
   * When true (default), the LSP plugin will lazily download a known
   * server into a per-user cache if it can't be found on PATH. Set to
   * false to disable auto-installation entirely.
   */
  autoInstall: boolean;
  /**
   * When true, known-but-not-started servers are pre-installed into the
   * cache in the background after eager startup (no servers are spawned).
   * Opt-in (default false) — on-demand starts already install lazily.
   */
  preinstall: boolean;
  servers: Record<string, DroneLspServerConfig>;
};

export type DroneMcpStdioServerConfig = {
  transport?: 'stdio';
  command: string;
  args?: string[];
  cwd?: string;
  env?: Record<string, string>;
  allowedTools?: string[];
  /** Timeout in ms for the initialize handshake after spawning. */
  spawnTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxResponseSizeBytes?: number;
  retryCount?: number;
  retryDelayMs?: number;
  maxListPages?: number;
  maxListItems?: number;
  /**
   * Wire encoding for stdio transport.
   * - `'content-length'` (default): standard MCP HTTP-style framing with
   *   `Content-Length` headers. Compatible with most MCP servers.
   * - `'line-delimited'`: one JSON object per line (newline-delimited JSON /
   *   NDJSON). Use for servers like Lightpanda that read stdin line-by-line
   *   instead of parsing Content-Length headers.
   */
  encoding?: 'content-length' | 'line-delimited';
};

export type DroneMcpOAuthConfig = {
  /** Turn on the OAuth flow for this server. */
  enabled: boolean;
  /** Pre-registered client ID. Omit to register dynamically. */
  clientId?: string;
  /** Pre-registered client secret. Prefer an environment-variable template. */
  clientSecret?: string;
  /** Scopes to request. Space-separated joins into the scope parameter. */
  scopes?: string[];
  /** Fixed callback port. Overrides the derived port. */
  callbackPort?: number;
  /** Send the RFC 8707 resource parameter. Default true. */
  resourceIndicator?: boolean;
};

export type DroneMcpStreamableHttpServerConfig = {
  transport: 'streamable_http';
  url: string;
  headers?: Record<string, string>;
  allowedTools?: string[];
  /** Timeout in ms for the initialize handshake after spawning. */
  spawnTimeoutMs?: number;
  requestTimeoutMs?: number;
  maxResponseSizeBytes?: number;
  retryCount?: number;
  retryDelayMs?: number;
  maxListPages?: number;
  maxListItems?: number;
  compatibilityMode?: 'strict' | 'permissive';
  auth?: DroneMcpOAuthConfig;
};

export type DroneMcpServerConfig =
  DroneMcpStdioServerConfig | DroneMcpStreamableHttpServerConfig;

export type DroneMcpRoot = {
  uri: string;
  name?: string;
};

export type DroneMcpConfig = {
  enabled: boolean;
  requestTimeoutMs: number;
  spawnTimeoutMs: number;
  retryCount: number;
  retryDelayMs: number;
  maxListPages: number;
  maxListItems: number;
  compatibilityMode: 'strict' | 'permissive';
  maxResponseSizeBytes: number;
  servers: Record<string, DroneMcpServerConfig>;
  roots?: DroneMcpRoot[];
};

export type DroneAgentConfig = {
  enabledPlugins: Record<string, boolean>;
  /** Plugin IDs loaded from external directories (for tracking). */
  externalPlugins: string[];
  /**
   * User-scoped trust map: absolute plugin directory path → 'trusted' | 'untrusted'.
   * Project-level plugins are checked against this before loading.
   */
  trustedPlugins: Record<string, 'trusted' | 'untrusted'>;
  systemPrompt: string;
  activePersona: string | null;
  llm: DroneLlmConfig;
  /** User-defined provider entries (providers = data, protocols = code). */
  providers: Record<string, DroneProviderConfig>;
  ollama: DroneOllamaConfig;
  openai: DroneOpenAiConfig;
  anthropic: DroneAnthropicConfig;
  openrouter: DroneOpenRouterConfig;
  session: DroneSessionConfig;
  lsp: DroneLspConfig;
  mcp: DroneMcpConfig;
  compaction: DroneCompactionConfig;
  memory: DroneMemoryConfig;
  wakelock: DroneWakelockConfig;
  checkpoint: DroneCheckpointConfig;
  herdr: DroneHerdrConfig;
  log: DroneLogConfig;
  terminal: DroneTerminalConfig;
  promptFile: DronePromptFileConfig;
  swarm: DroneSwarmConfig;
  search: DroneSearchConfig;
  tui: DroneTuiConfig;
  file: DroneFileConfig;
};

export type PartialDroneAgentConfig = Partial<{
  enabledPlugins: Record<string, boolean> | null;
  externalPlugins: string[];
  trustedPlugins: Record<string, 'trusted' | 'untrusted' | null> | null;
  systemPrompt: string;
  activePersona: string | null;
  llm: Partial<DroneLlmConfig>;
  providers: Record<string, DroneProviderConfig | null> | null;
  ollama: Partial<DroneOllamaConfig>;
  openai: Partial<DroneOpenAiConfig>;
  anthropic: Partial<DroneAnthropicConfig>;
  openrouter: Partial<DroneOpenRouterConfig>;
  session: Partial<DroneSessionConfig>;
  lsp: Partial<Omit<DroneLspConfig, 'servers'>> & {
    servers?: Record<string, DroneLspServerConfig | null> | null;
  };
  mcp: Partial<Omit<DroneMcpConfig, 'servers'>> & {
    servers?: Record<string, DroneMcpServerConfig | null> | null;
  };
  compaction: Partial<DroneCompactionConfig>;
  memory: Partial<DroneMemoryConfig>;
  wakelock: Partial<DroneWakelockConfig>;
  checkpoint: Partial<DroneCheckpointConfig>;
  herdr: Partial<DroneHerdrConfig>;
  log: Partial<DroneLogConfig>;
  promptFile: Partial<DronePromptFileConfig>;
  terminal: Partial<DroneTerminalConfig>;
  swarm: Partial<DroneSwarmConfig>;
  search: Partial<DroneSearchConfig>;
  tui?: Partial<DroneTuiConfig>;
  file: Partial<DroneFileConfig>;
}>;

export type DroneConfigScope = 'default' | 'user' | 'project';

export type DroneConfigLayer = {
  scope: DroneConfigScope;
  path?: string;
  config: PartialDroneAgentConfig;
};

export type DroneResolvedConfig = {
  config: DroneAgentConfig;
  layers: DroneConfigLayer[];
  /**
   * Present when legacy LLM sections were migrated to providers entries —
   * surface as a deprecation notice at startup.
   */
  migrationNotice?: string;
  /**
   * Non-fatal provider-config warnings (scope policy, alias chains, …).
   */
  warnings?: string[];
};

// ── Config helper functions ─────────────────────────────────────────

const CONFIG_MERGE_SPEC: MergeSpec = {
  replace: ['externalPlugins', 'systemPrompt'],
  replaceNullable: ['activePersona'],
  mergeMaps: ['enabledPlugins', 'trustedPlugins', 'providers'],
  merge: [
    'ollama',
    'compaction',
    'memory',
    'wakelock',
    'checkpoint',
    'herdr',
    'log',
    'terminal',
    'search',
  ],
  deepMerge: {
    openai: { replace: ['models'] },
    anthropic: { replace: ['models'] },
    openrouter: { replace: ['models'] },
    lsp: { mergeMaps: ['servers'] },
    mcp: { mergeMaps: ['servers'] },
    promptFile: { mergeArrays: ['files'] },
    // llm scalars (provider/active/reasoningLevel) replace; modelRoles merges
    // per-key so distinct roles from different scopes combine (user sets
    // summarizer, beacon underlay sets wizard → both apply).
    llm: { deepMerge: { modelRoles: {} } },
    session: {
      deepMerge: {
        guardrail: { deepMerge: {} },
        retry: { deepMerge: {} },
      },
    },
    swarm: { deepMerge: { knowledgeSync: {}, sessionImport: {}, memory: {} } },
    tui: {
      deepMerge: {
        syntaxHighlighting: { deepMerge: { colors: {} } },
      },
    },
  },
};

export function createDefaultAgentConfig(
  overrides?: Partial<DroneAgentConfig>
): DroneAgentConfig {
  const base: DroneAgentConfig = {
    enabledPlugins: {},
    externalPlugins: [],
    trustedPlugins: {},
    systemPrompt:
      '`drone agent` harness initialized. Use available tools to answer ' +
      'questions and perform tasks. Keep responses concise and relevant, and use ' +
      'as few words as possible without sacrificing clarity. Always proceed exactly ' +
      'as instructed. If a question or request is ambiguous, ask for clarification. ' +
      'If a question is unanswerable, respond with "I don\'t know." If a task is ' +
      'impossible, respond with "I cannot, because..."',
    activePersona: null,
    llm: {
      provider: 'ollama',
      modelRoles: {},
      streaming: true,
    },
    providers: {},
    ollama: {
      host: 'http://127.0.0.1:11434',
      model: 'llama3.1',
    },
    openai: {
      apiKey: '',
      defaultModel: 'gpt-5.3-codex',
      baseUrl: 'https://api.openai.com/v1',
      models: [
        { id: 'gpt-5.4-pro', contextWindow: 1000000 },
        { id: 'gpt-5.3-codex', contextWindow: 400000 },
        { id: 'gpt-5.4-mini', contextWindow: 400000 },
      ],
    },
    anthropic: {
      apiKey: '',
      defaultModel: 'claude-sonnet-4-6',
      baseUrl: 'https://api.anthropic.com',
      apiVersion: '2023-06-01',
      models: [
        { id: 'claude-haiku-4-5', contextWindow: 200000 },
        { id: 'claude-sonnet-4-6', contextWindow: 1000000 },
        { id: 'claude-opus-4-8', contextWindow: 1000000 },
      ],
    },
    openrouter: {
      apiKey: '',
      defaultModel: 'openai/gpt-5.3-codex',
      baseUrl: 'https://openrouter.ai/api/v1',
      models: [
        { id: 'openai/gpt-5.3-codex', contextWindow: 400000 },
        { id: 'anthropic/claude-opus-4.8', contextWindow: 1000000 },
        { id: 'google/gemini-2.0-flash-001', contextWindow: 1000000 },
      ],
    },
    session: {
      contextWindowTokens: 32768,
      responseReserveTokens: 4096,
      maxToolIterations: 50,
      maxImageSizeBytes: 20 * 1024 * 1024,
      maxImagesPerMessage: 20,
      announceToolRemovals: true,
      announceSlashCommandHints: true,
      promptOnToolIterationLimit: false,
      maxToolResultTokensPercent: 15,
      maxToolBatchTokensPercent: 30,
      shutdownTimeoutMs: 30000,
      guardrail: {
        brokenResponses: { hintAfter: 2, maxHints: 2 },
        reasoningOnlyResponses: { hintAfter: 4, maxHints: 2 },
        identicalToolCalls: { hintAfter: 2, maxHints: 3 },
        deduplicateToolCalls: { enabled: true },
      },
      retry: {
        maxRetries: 3,
        maxWaitMs: 30000,
        promptOnError: true,
        backoffBaseMs: 1000,
        backoffFactor: 2,
      },
    },
    lsp: {
      enabled: true,
      diagnosticTokenBudget: 500,
      requestTimeoutMs: 5000,
      preferExternal: false,
      autoInstall: true,
      preinstall: false,
      servers: {},
    },
    mcp: {
      enabled: true,
      requestTimeoutMs: 10000,
      spawnTimeoutMs: 30000,
      retryCount: 1,
      retryDelayMs: 200,
      maxListPages: 25,
      maxListItems: 500,
      compatibilityMode: 'strict',
      maxResponseSizeBytes: 1048576,
      servers: {},
    },
    compaction: {
      enabled: true,
      strategy: 'summary-drop',
      softThresholdPercent: 50,
      slicePercent: 25,
      minTurnsToCompact: 4,
      summaryMaxTokens: 800,
      summaryBudgetPercent: 20,
      nudgeMarginPercent: 10,
    },
    memory: {
      enabled: true,
    },
    wakelock: {
      enabled: true,
    },
    checkpoint: {
      autoOnSessionEnd: false,
      autoOnRoundComplete: false,
    },
    herdr: {
      enabled: true,
      resumeCommand: 'drone-agent',
      agentLabel: 'drone-agent',
    },
    log: {
      enabled: true,
    },
    terminal: {
      enabled: false,
      maxActiveSessions: 5,
      defaultShell: '',
      defaultCols: 80,
      defaultRows: 24,
    },
    promptFile: {
      enabled: false,
      files: [],
    },
    swarm: {
      knowledgeSync: {
        enabled: true,
        pushInsights: true,
        pullOnStartup: true,
        pullIntervalMinutes: 60,
      },
      sessionImport: {
        maxChunks: 5,
        chunkTokenBudgetPercent: 12,
      },
      memory: {
        enabled: false,
        topK: 5,
        minScore: 0.35,
        anchors: {
          tags: [],
          boostPerTag: 0.08,
          boostTitle: 0.05,
        },
        window: {
          maxQueryTokens: 6000,
          maxQuerySegments: 3,
        },
      },
    },
    search: {
      enabled: false,
      paths: [],
    },
    file: { globMaxResults: 500, listMaxResults: 500 },
    tui: {
      syntaxHighlighting: {
        colors: {
          keyword: 'magenta',
          function: 'cyan',
          'function-variable': 'cyan',
          string: 'green',
          number: 'yellow',
          comment: 'gray',
          emphasis: 'italic',
          strong: 'bold',
          variable: 'blue',
          attr: 'yellow',
          tag: 'magenta',
          built_in: 'cyan',
          literal: 'yellow',
          selector: 'yellow',
          'selector-class': 'yellow',
          'selector-id': 'yellow',
          property: 'blue',
          title: 'cyan',
          params: 'white',
          sub: 'gray',
          sup: 'gray',
        },
        codeBackground: 'gray',
      },
    },
  };
  return { ...base, ...overrides };
}

/**
 * Config for proactive swarm-memory retrieval (`swarm.memory`).
 */
export type DroneSwarmMemoryConfig = {
  /** Master switch. Disabled = the fragment is hidden and no network calls are made. */
  enabled: boolean;
  /**
   * @deprecated Moved to the beacon's `ranking` config block. Ignored here.
   */
  topK?: number;
  /**
   * @deprecated Moved to the beacon's `ranking` config block. Ignored here.
   */
  minScore?: number;
  /**
   * @deprecated Moved to the beacon's `ranking` config block. Ignored here.
   */
  anchors?: {
    tags: string[];
    boostPerTag?: number;
    boostTitle?: number;
  };
  /** Query assembly budgeting (client-side; the embedder truncates from the end). */
  window?: {
    /** Token budget per assembled query input. */
    maxQueryTokens?: number;
    /** Maximum number of segmented query inputs per refresh (plus the current query). */
    maxQuerySegments?: number;
  };
};

export function applyAgentConfigLayer(
  baseConfig: DroneAgentConfig,
  layer: PartialDroneAgentConfig
): DroneAgentConfig {
  return deepMerge(baseConfig, layer, CONFIG_MERGE_SPEC) as DroneAgentConfig;
}

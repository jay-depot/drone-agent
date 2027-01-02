// ── Drone Core: Public API ─────────────────────────────────────────
//
// This file re-exports all public types and utilities from the drone-core
// library. The implementation is split across multiple modules:
//
//   - position-types.ts  : Position resolution types (AmbiguousPositionError)
//   - config-types.ts     : Configuration types and helpers
//   - session-types.ts    : Session, message, tool, and token types
//   - lsp-types.ts        : LSP server types
//   - mcp-types.ts        : MCP server types
//   - skill-types.ts      : Skill definition types
//   - persona-types.ts    : Persona definition and capability types
//   - domain-types.ts     : Domain types for beacon/coordinator
//   - provider-types.ts   : Provider types for brokers
//   - image-mime.ts       : Extension → image MIME type detection
//   - capabilities.ts     : Capability registry types
//   - portable-context-types.ts : Portable-context serialization types
//   - plugin-system.ts    : Plugin infrastructure types
//   - utils.ts            : Utility functions
//   - runtime-flags.ts    : Runtime flag registry for system prompt injection
//   - tool-registry.ts    : ToolRegistry class
//   - token-estimate.ts   : Token estimation functions
//   - config-schema.ts     : Config schema and parsing
//   - wiki-types.ts       : Wiki page types for swarm knowledge base
//   - swarm-fragment-types.ts : Swarm prompt fragment types
//   - extension-types.ts  : Swarm extension protocol wire types
//   - config-keys.ts      : Config key allowlists
//
// -----------------------------------------------------------------------

// ── Position types ──────────────────────────────────────────────────

export type { AmbiguousMatch } from './position-types.js';
export {
  AmbiguousPositionError,
  buildAmbiguousMatches,
  HARD_CONTEXT_LINES,
  SOFT_CONTEXT_LINES,
} from './position-types.js';

// ── Config types ────────────────────────────────────────────────────

export {
  PRECEDENCE_SWARM,
  PRECEDENCE_COORDINATOR,
  PRECEDENCE_USER,
  PRECEDENCE_PERSONA_USER,
  PRECEDENCE_PROJECT,
  PRECEDENCE_PERSONA_PROJECT,
  PRECEDENCE_LLM_PROVIDER,
} from './config-types.js';

export type {
  DronePluginDependency,
  DronePluginMetadata,
  DroneReasoningLevel,
  DroneOllamaConfig,
  DroneLlmConfig,
  DroneOpenAiModelConfig,
  DroneOpenAiConfig,
  DroneAnthropicModelConfig,
  DroneAnthropicConfig,
  DroneOpenRouterModelConfig,
  DroneOpenRouterConfig,
  DroneSessionConfig,
  DroneSessionRetryConfig,
  DroneGuardrailThresholdConfig,
  DroneGuardrailConfig,
  DroneToolCallDedupConfig,
  DroneCompactionStrategy,
  DroneCompactionConfig,
  DroneMemoryConfig,
  DroneWakelockConfig,
  DroneLogConfig,
  DroneTerminalConfig,
  DronePromptFileConfig,
  DroneKnowledgeSyncConfig,
  DroneSessionImportConfig,
  DroneSwarmConfig,
  DroneSwarmMemoryConfig,
  DroneSearchPath,
  DroneSearchConfig,
  DroneLspSpawnServerConfig,
  DroneLspExternalServerConfig,
  DroneLspServerConfig,
  DroneLspConfig,
  DroneMcpStdioServerConfig,
  DroneMcpStreamableHttpServerConfig,
  DroneMcpOAuthConfig,
  DroneMcpServerConfig,
  DroneMcpRoot,
  DroneMcpConfig,
  DroneAgentConfig,
  PartialDroneAgentConfig,
  DroneConfigScope,
  DroneConfigLayer,
  DroneResolvedConfig,
} from './config-types.js';

export {
  createDefaultAgentConfig,
  applyAgentConfigLayer,
} from './config-types.js';

// ── Config key allowlists ─────────────────────────────────────────────

export {
  CoordinatorConfigEntry,
  ResolvedConfigEntry,
  KNOWN_CONFIG_KEYS,
  UNDERLAY_ALLOWLIST,
  isUnderlayAllowed,
  MCP_SERVER_ENTRY_KEY_PATTERN,
  McpEntryCheck,
  checkDistributableMcpEntry,
  SECRET_REF_PATTERN,
  extractSecretRefs,
} from './config-keys.js';

// ── Session types ────────────────────────────────────────────────────

export type {
  DroneLogger,
  DroneImageContent,
  DroneToolResult,
  DroneToolJsonSchemaProperty,
  DroneToolJsonSchema,
  DroneChatMessage,
  DroneSessionMessage,
  DroneSessionTurn,
  DroneToolCall,
  DroneToolDescriptor,
  DroneChatResponse,
  DroneLlmUsage,
  DroneContextWindowInfo,
  DroneTokenEstimate,
  DroneSessionSafetyTrimPayload,
  DroneConversationEvent,
  SessionStatus,
  ToolRenderState,
  StreamDeltaKind,
} from './session-types.js';

export {
  SESSION_STATUSES,
  toDroneLlmUsage,
  STREAM_DELTA_KINDS,
  isStreamDeltaKind,
} from './session-types.js';

// ── Skill types ────────────────────────────────────────────────────

export type { DroneSkillDefinition } from './skill-types.js';

// ── Persona types ────────────────────────────────────────────────────

export type {
  DronePersonaDefinition,
  DronePersonaCapability,
} from './persona-types.js';

// ── Domain types ────────────────────────────────────────────────────

export type {
  Persona,
  Skill,
  CreatePersonaRequest,
  CreateSkillRequest,
  Macro,
  CreateMacroRequest,
} from './domain-types.js';
export { skillStorageKey } from './skill-key.js';

// ── Macro types ─────────────────────────────────────────────────────

export type { DroneMacroStep, DroneMacroDefinition } from './macro-types.js';
export {
  RESERVED_MACRO_COMMANDS,
  macroCommandName,
  macroId,
} from './macro-types.js';
export { parseMacroFile, substituteMacroArgs } from './macro-parser.js';

// ── LSP types ───────────────────────────────────────────────────────

export type {
  DroneLspPosition,
  DroneLspRange,
  DroneLspDiagnostic,
  DroneLspHoverResult,
  DroneLspServerState,
  DroneLspInstallSpec,
} from './lsp-types.js';
export type { DroneLspPlatformKey, DroneLspPlatformSpec } from './lsp-types.js';
export {
  commandExistsOnPath,
  resolveDroneExecutable,
  defaultStandardDirs,
  type ResolveDroneExecutableOptions,
  type DefaultStandardDirsOptions,
} from './utils.js';

// ── MCP types ───────────────────────────────────────────────────────

export type {
  DroneMcpServerState,
  DroneMcpMountedToolMeta,
  DroneMcpPromptArgument,
  DroneMcpPromptMeta,
  DroneMcpResourceMeta,
  DroneMcpResourceTemplateMeta,
  DroneMcpError,
} from './mcp-types.js';

// ── Provider types ──────────────────────────────────────────────────

export type {
  DroneSkillProvider,
  DroneRecallEnhancer,
  DronePersonaProvider,
  DronePersonaWriter,
  DroneSkillWriter,
  DroneOwnedSkillWriter,
  DroneMacroProvider,
  DroneLlmProvider,
  DroneChatRequest,
  DroneStreamDelta,
  DroneLlmProviderRegistration,
} from './provider-types.js';
export { DroneLlmError } from './provider-types.js';

// ── Provider/protocol/model config types ─────────────────────────────

export type {
  DroneAutoImportMode,
  DroneModelEntryConfig,
  DroneProviderConfig,
  ResolvedProviderConfig,
  DiscoveredModel,
  LlmParameterSpec,
  LlmParameterSchema,
  LlmProtocolDriver,
} from './provider-config-types.js';

export type { ModelSelection } from './model-selection.js';
export {
  WELL_KNOWN_MODEL_ROLES,
  parseModelSelection,
  formatModelSelection,
  isValidFullModelSelection,
  resolveInteractiveSelection,
  resolveConfiguredReasoningLevel,
  type DroneModelRole,
} from './model-selection.js';

// ── Capability types ─────────────────────────────────────────────────

export type {
  DroneConfigInjector,
  DroneConfigCapability,
  DroneSkillsCapability,
  DroneLlmCapability,
  DroneLlmUsageLedgerEntry,
  DroneResolvedModelRole,
  DronePrincipleEntry,
  DronePrinciplesCapability,
  DroneInsightEntry,
  DroneInsightStorageEngine,
  DronePrincipleStorageEngine,
  DroneSelfImprovementCapability,
  DroneEmbeddingProvider,
  SearchResult,
  IndexResult,
  DroneSwarmCapability,
  DroneSessionImportCapability,
  DroneCheckpointCapability,
  DroneMacrosCapability,
  DroneCronEntry,
  DroneCronCapability,
} from './capabilities.js';

// ── Embedding model registry ─────────────────────────────────────────

export type {
  DroneEmbeddingTask,
  DroneEmbeddingModelSpec,
} from './embedding-models.js';
export {
  NOMIC_EMBED_TEXT_V1_5,
  EMBEDDING_MODELS,
  getEmbeddingModel,
  listEmbeddingModels,
  listEmbeddingModelIds,
} from './embedding-models.js';

// ── Reference types ──────────────────────────────────────────────────

export type {
  DroneReferenceContext,
  DroneReferenceResolution,
  DroneReferenceKindResolver,
  DroneReferenceExpansion,
  DroneReferenceCapability,
} from './reference-types.js';
export {
  DRONE_REFERENCE_CAPABILITY_ID,
  RESERVED_REFERENCE_KINDS,
} from './reference-types.js';

// ── Portable-context types ───────────────────────────────────────────

export type {
  DronePortableContextTool,
  DronePortableContextSessionTurn,
  DronePortableContextSession,
  DronePortableContextExport,
  DronePortableContextExportContext,
  DronePortableContextImportContext,
  DronePortableContextContributor,
  DronePortableContextImportResult,
  DronePortableContextCapability,
} from './portable-context-types.js';
export {
  DRONE_PORTABLE_CONTEXT_CAPABILITY_ID,
  CONTINUATION_DISCLOSURE_MARKER,
  MIN_CONTEXT_SCHEMA_VERSION,
  MAX_CONTEXT_SCHEMA_VERSION,
  CURRENT_CONTEXT_SCHEMA_VERSION,
} from './portable-context-types.js';

// ── Image MIME detection ─────────────────────────────────────────────

export {
  IMAGE_MIME_BY_EXT,
  SUPPORTED_IMAGE_EXTENSIONS,
  imageMimeForExtension,
  imageMimeForPath,
} from './image-mime.js';

// ── Wiki types ────────────────────────────────────────────────────────

export type {
  DroneWikiPageMeta,
  DroneWikiPage,
  DroneWikiSearchResult,
  DroneWikiTagCount,
} from './wiki-types.js';

// ── Swarm prompt fragment types ──────────────────────────────────────

export type { DroneSwarmFragment } from './swarm-fragment-types.js';
export {
  BROADCAST_TARGET,
  validateFragmentId,
} from './swarm-fragment-types.js';

// ── Swarm extension protocol types ───────────────────────────────────

export type {
  DroneExtensionCapability,
  DroneExtensionBundle,
  DroneExtensionManifest,
  DroneSessionSnapshot,
  DroneInjectionKind,
  DroneInjectedToolSelection,
  DroneInjectFrame,
  DroneInjectRemoveFrame,
  DroneManifestFrame,
  DroneExtensionEventFrame,
  DroneSessionEndedEvent,
} from './extension-types.js';
export { EXTENSION_PROTOCOL_VERSION } from './extension-types.js';
export { isCapabilityCallableBy } from './extension-types.js';

// ── Plugin system types ──────────────────────────────────────────────

export type {
  DronePlugin,
  DronePluginStatus,
  DroneToolDefinition,
  DroneToolUnmountResult,
  DroneToolExecutionContext,
  DronePromptFragment,
  DroneAfterToolCallPayload,
  DroneSessionClearPayload,
  DroneSessionRecyclePayload,
  DronePluginHooks,
  DroneStandardHookName,
  DronePluginRegistration,
  DroneElicitationQuestionChoice,
  DroneElicitationQuestion,
  DroneElicitationAnswers,
  DroneElicitation,
  DroneWorkflowContext,
  DroneWorkflowResult,
  DroneWorkflowRunReturn,
  DroneWorkflow,
  DroneSlashCommandSessionManager,
  DroneSlashCommandContext,
  DroneSlashCommand,
  DroneSlashInvocation,
} from './plugin-system.js';

// ── Utils ───────────────────────────────────────────────────────────

export { deepMerge } from './deep-merge.js';
export type { MergeSpec } from './deep-merge.js';

export {
  matchGlob,
  filterByGlobPatterns,
  createConsoleLogger,
  getCanonicalToolName,
  toToolResultContent,
} from './utils.js';

// ── ToolRegistry ──────────────────────────────────────────────────────

export { ToolRegistry } from './tool-registry.js';
// ── Sorted Registry ─────────────────────────────────────────────────

export {
  insertSortedByPrecedence,
  removeById,
  insertWriterSorted,
} from './sorted-registry.js';

// ── Token estimation ─────────────────────────────────────────────────

export {
  estimateSessionBudget,
  estimateMessageTokens,
  estimateTurnTokens,
  estimateToolDescriptorTokens,
  estimateTextTokens,
} from './token-estimate.js';

// ── Config schema ───────────────────────────────────────────────────

export {
  PartialDroneAgentConfigSchema,
  parseConfigWithSchema,
  transformEnvVars,
  validateProviders,
  validateModelRoles,
} from './config-schema.js';
export type { PartialDroneAgentConfigDecoded } from './config-schema.js';

// ── Runtime flags ────────────────────────────────────────────────────

export type { RuntimeFlagRegistry } from './runtime-flags.js';
export { createRuntimeFlagRegistry } from './runtime-flags.js';

// ── Debug flags ─────────────────────────────────────────────────────

export type { DebugFlagRegistry } from './debug-flags.js';
export { createDebugFlagRegistry } from './debug-flags.js';

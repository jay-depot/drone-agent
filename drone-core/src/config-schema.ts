/**
 * TypeBox schemas for drone-agent configuration.
 *
 * Defines the full config schema using @sinclair/typebox, which provides
 * runtime validation + TypeScript type inference from a single source of
 * truth. Replaces the hand-rolled validation helpers in
 * drone-agent/src/runtime/config.ts.
 */

import { type StaticDecode, Type } from '@sinclair/typebox';
import { Value } from '@sinclair/typebox/value';

import type {
  DroneProviderConfig,
  ProviderConfigValidationResult,
} from './provider-config-types.js';
import type { PartialDroneAgentConfig } from './config-types.js';
import { WELL_KNOWN_MODEL_ROLES } from './model-selection.js';
export type { ProviderConfigValidationResult };

// ── Helper schemas ───────────────────────────────────────────────────

const NonEmptyString = Type.String({ minLength: 1 });
const PositiveNumber = Type.Number({ exclusiveMinimum: 0 });
const PositiveInteger = Type.Integer({ exclusiveMinimum: 0 });
const NonNegativeInteger = Type.Integer({ minimum: 0 });
const NonNegativeNumber = Type.Number({ minimum: 0 });
const Percent = Type.Number({ exclusiveMinimum: 0, maximum: 100 });

const GuardrailThresholdSchema = Type.Object({
  hintAfter: Type.Optional(NonNegativeInteger),
  maxHints: Type.Optional(NonNegativeInteger),
});

const ToolCallDedupSchema = Type.Object({
  enabled: Type.Optional(Type.Boolean()),
});

const GuardrailSchema = Type.Object({
  brokenResponses: Type.Optional(GuardrailThresholdSchema),
  reasoningOnlyResponses: Type.Optional(GuardrailThresholdSchema),
  identicalToolCalls: Type.Optional(GuardrailThresholdSchema),
  deduplicateToolCalls: Type.Optional(ToolCallDedupSchema),
});

const RetrySchema = Type.Object({
  maxRetries: Type.Optional(NonNegativeInteger),
  maxWaitMs: Type.Optional(PositiveNumber),
  promptOnError: Type.Optional(Type.Boolean()),
  backoffBaseMs: Type.Optional(PositiveNumber),
  backoffFactor: Type.Optional(PositiveNumber),
});

// ── OpenRouter model config (used in both standalone and nested) ─────

const OpenRouterModelConfigSchema = Type.Object({
  id: NonEmptyString,
  contextWindow: PositiveNumber,
});

const OpenAiModelConfigSchema = Type.Object({
  id: NonEmptyString,
  contextWindow: PositiveNumber,
});

const AnthropicModelConfigSchema = Type.Object({
  id: NonEmptyString,
  contextWindow: PositiveNumber,
});

// ── Provider config (new provider/model format) ─────────────────────

const DroneModelEntrySchema = Type.Object({
  model: Type.Optional(Type.String({ minLength: 1 })),
  parameters: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  contextWindow: Type.Optional(PositiveNumber),
  maxOutputTokens: Type.Optional(PositiveInteger),
  hasVision: Type.Optional(Type.Boolean()),
  supportsTools: Type.Optional(Type.Boolean()),
  reasoningLevel: Type.Optional(
    Type.Union([
      Type.Literal('off'),
      Type.Literal('low'),
      Type.Literal('medium'),
      Type.Literal('high'),
      Type.Literal('max'),
    ])
  ),
});

export const DroneProviderSchema = Type.Object({
  protocol: NonEmptyString,
  baseUrl: Type.Optional(NonEmptyString),
  apiKey: Type.Optional(Type.String()),
  apiVersion: Type.Optional(NonEmptyString),
  orgId: Type.Optional(NonEmptyString),
  headers: Type.Optional(Type.Record(Type.String(), Type.String())),
  parameters: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  extra: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  sendUsageInclude: Type.Optional(Type.Boolean()),
  autoImport: Type.Optional(
    Type.Union([
      Type.Literal('off'),
      Type.Literal('onSelect'),
      Type.Literal('all'),
    ])
  ),
  models: Type.Optional(Type.Record(Type.String(), DroneModelEntrySchema)),
});

// ── LSP server configs ──────────────────────────────────────────────

const LspSpawnServerConfigSchema = Type.Object({
  transport: Type.Optional(Type.Literal('stdio')),
  language: Type.Optional(Type.String()),
  command: NonEmptyString,
  args: Type.Optional(Type.Array(Type.String())),
  fileExtensions: Type.Optional(Type.Array(Type.String())),
  rootPatterns: Type.Optional(Type.Array(Type.String())),
  autoInstall: Type.Optional(Type.Boolean()),
});

const LspExternalServerConfigSchema = Type.Object({
  transport: Type.Literal('tcp'),
  language: Type.Optional(Type.String()),
  host: NonEmptyString,
  port: PositiveInteger,
  fileExtensions: Type.Optional(Type.Array(Type.String())),
  rootPatterns: Type.Optional(Type.Array(Type.String())),
});

const LspServerConfigSchema = Type.Union([
  LspSpawnServerConfigSchema,
  LspExternalServerConfigSchema,
]);

// ── MCP server configs ──────────────────────────────────────────────

const McpStdioServerConfigSchema = Type.Object({
  transport: Type.Optional(Type.Literal('stdio')),
  command: NonEmptyString,
  args: Type.Optional(Type.Array(Type.String())),
  cwd: Type.Optional(Type.String()),
  env: Type.Optional(Type.Record(Type.String(), Type.String())),
  allowedTools: Type.Optional(Type.Array(Type.String())),
  requestTimeoutMs: Type.Optional(PositiveNumber),
  retryCount: Type.Optional(NonNegativeInteger),
  retryDelayMs: Type.Optional(NonNegativeNumber),
  maxListPages: Type.Optional(PositiveInteger),
  maxListItems: Type.Optional(PositiveInteger),
  encoding: Type.Optional(
    Type.Union([Type.Literal('content-length'), Type.Literal('line-delimited')])
  ),
});

const McpOAuthConfigSchema = Type.Object({
  enabled: Type.Boolean(),
  clientId: Type.Optional(NonEmptyString),
  clientSecret: Type.Optional(NonEmptyString),
  scopes: Type.Optional(Type.Array(Type.String())),
  callbackPort: Type.Optional(PositiveInteger),
  resourceIndicator: Type.Optional(Type.Boolean()),
});

const McpStreamableHttpServerConfigSchema = Type.Object({
  transport: Type.Literal('streamable_http'),
  url: NonEmptyString,
  headers: Type.Optional(Type.Record(Type.String(), Type.String())),
  allowedTools: Type.Optional(Type.Array(Type.String())),
  requestTimeoutMs: Type.Optional(PositiveNumber),
  retryCount: Type.Optional(NonNegativeInteger),
  retryDelayMs: Type.Optional(NonNegativeNumber),
  maxListPages: Type.Optional(PositiveInteger),
  maxListItems: Type.Optional(PositiveInteger),
  compatibilityMode: Type.Optional(
    Type.Union([Type.Literal('strict'), Type.Literal('permissive')])
  ),
  auth: Type.Optional(McpOAuthConfigSchema),
});

const McpServerConfigSchema = Type.Union([
  McpStdioServerConfigSchema,
  McpStreamableHttpServerConfigSchema,
]);

// ── Top-level partial config schema ───────────────────────────────────
// Every nested property is Optional so that partial configs (user/project
// layers that only set a few fields) validate correctly.

export const PartialDroneAgentConfigSchema = Type.Partial(
  Type.Object({
    enabledPlugins: Type.Union([
      Type.Array(Type.String()),
      Type.Record(Type.String(), Type.Boolean()),
      Type.Null(),
    ]),
    externalPlugins: Type.Optional(Type.Array(Type.String())),
    trustedPlugins: Type.Optional(
      Type.Union([
        Type.Record(
          Type.String(),
          Type.Union([
            Type.Literal('trusted'),
            Type.Literal('untrusted'),
            Type.Null(),
          ])
        ),
        Type.Null(),
      ])
    ),
    systemPrompt: Type.String(),
    activePersona: Type.Union([Type.String(), Type.Null()]),
    ollama: Type.Object({
      host: Type.Optional(Type.String()),
      model: Type.Optional(Type.String()),
    }),
    llm: Type.Object({
      provider: Type.Optional(Type.String()),
      active: Type.Optional(
        Type.String({
          pattern: '^[^/]+/.+',
        })
      ),
      modelRoles: Type.Optional(
        Type.Record(
          Type.String(),
          Type.String({
            pattern: '^[^/]+/.+',
          })
        )
      ),
      reasoningLevel: Type.Optional(
        Type.Union([
          Type.Literal('off'),
          Type.Literal('low'),
          Type.Literal('medium'),
          Type.Literal('high'),
          Type.Literal('max'),
        ])
      ),
    }),
    providers: Type.Union([
      Type.Record(
        Type.String(),
        Type.Union([DroneProviderSchema, Type.Null()])
      ),
      Type.Null(),
    ]),
    openrouter: Type.Object({
      apiKey: Type.Optional(Type.String()),
      defaultModel: Type.Optional(Type.String()),
      baseUrl: Type.Optional(Type.String()),
      models: Type.Optional(Type.Array(OpenRouterModelConfigSchema)),
    }),
    openai: Type.Object({
      apiKey: Type.Optional(Type.String()),
      defaultModel: Type.Optional(Type.String()),
      baseUrl: Type.Optional(Type.String()),
      orgId: Type.Optional(Type.String()),
      models: Type.Optional(Type.Array(OpenAiModelConfigSchema)),
    }),
    anthropic: Type.Object({
      apiKey: Type.Optional(Type.String()),
      defaultModel: Type.Optional(Type.String()),
      baseUrl: Type.Optional(Type.String()),
      apiVersion: Type.Optional(Type.String()),
      models: Type.Optional(Type.Array(AnthropicModelConfigSchema)),
    }),
    session: Type.Object({
      contextWindowTokens: Type.Optional(PositiveNumber),
      responseReserveTokens: Type.Optional(PositiveNumber),
      maxToolIterations: Type.Optional(PositiveInteger),
      promptOnToolIterationLimit: Type.Optional(Type.Boolean()),
      maxImagesPerMessage: Type.Optional(PositiveInteger),
      announceToolRemovals: Type.Optional(Type.Boolean()),
      announceSlashCommandHints: Type.Optional(Type.Boolean()),
      maxToolResultTokensPercent: Type.Optional(Percent),
      maxToolBatchTokensPercent: Type.Optional(Percent),
      guardrail: Type.Optional(GuardrailSchema),
      retry: Type.Optional(RetrySchema),
      shutdownTimeoutMs: Type.Optional(PositiveInteger),
    }),
    lsp: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
      diagnosticTokenBudget: Type.Optional(PositiveNumber),
      requestTimeoutMs: Type.Optional(PositiveNumber),
      preferExternal: Type.Optional(Type.Boolean()),
      autoInstall: Type.Optional(Type.Boolean()),
      preinstall: Type.Optional(Type.Boolean()),
      servers: Type.Optional(
        Type.Union([
          Type.Record(
            Type.String(),
            Type.Union([LspServerConfigSchema, Type.Null()])
          ),
          Type.Null(),
        ])
      ),
    }),
    mcp: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
      requestTimeoutMs: Type.Optional(PositiveNumber),
      retryCount: Type.Optional(NonNegativeInteger),
      retryDelayMs: Type.Optional(NonNegativeNumber),
      maxListPages: Type.Optional(PositiveInteger),
      maxListItems: Type.Optional(PositiveInteger),
      compatibilityMode: Type.Optional(
        Type.Union([Type.Literal('strict'), Type.Literal('permissive')])
      ),
      servers: Type.Optional(
        Type.Union([
          Type.Record(
            Type.String(),
            Type.Union([McpServerConfigSchema, Type.Null()])
          ),
          Type.Null(),
        ])
      ),
    }),
    compaction: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
      strategy: Type.Optional(Type.Literal('summary-drop')),
      softThresholdPercent: Type.Optional(Percent),
      slicePercent: Type.Optional(Percent),
      minTurnsToCompact: Type.Optional(PositiveInteger),
      summaryMaxTokens: Type.Optional(PositiveNumber),
      summaryBudgetPercent: Type.Optional(Percent),
      nudgeMarginPercent: Type.Optional(Percent),
    }),
    memory: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
    }),
    log: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
    }),
    terminal: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
      maxActiveSessions: Type.Optional(PositiveInteger),
      defaultShell: Type.Optional(Type.String()),
      defaultCols: Type.Optional(PositiveInteger),
      defaultRows: Type.Optional(PositiveInteger),
    }),
    promptFile: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
      files: Type.Optional(Type.Array(Type.String())),
    }),
    search: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
      paths: Type.Optional(
        Type.Array(
          Type.Object({
            path: Type.String(),
            ragSource: Type.Optional(
              Type.Boolean({
                description:
                  'Include this folder in swarm-memory RAG retrieval. File hits compete with wiki entries for the same swarm.memory.topK slots. Default false.',
              })
            ),
            includeHidden: Type.Optional(
              Type.Boolean({
                description:
                  'Intended future functionality — not yet honored. .git and node_modules are always excluded.',
              })
            ),
            includeNodeModules: Type.Optional(
              Type.Boolean({
                description:
                  'Intended future functionality — not yet honored. .git and node_modules are always excluded.',
              })
            ),
            exclude: Type.Optional(
              Type.Array(Type.String(), {
                description:
                  'Glob patterns (minimatch) applied to each file path relative to this search root, excluding matches from semantic search results. Applied at query time.',
              })
            ),
          })
        )
      ),
    }),
    wakelock: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
    }),
    file: Type.Object({
      globMaxResults: Type.Optional(PositiveInteger),
      listMaxResults: Type.Optional(PositiveInteger),
    }),
    checkpoint: Type.Object({
      autoOnSessionEnd: Type.Optional(Type.Boolean()),
      autoOnRoundComplete: Type.Optional(Type.Boolean()),
    }),
    herdr: Type.Object({
      enabled: Type.Optional(Type.Boolean()),
      resumeCommand: Type.Optional(Type.String()),
      agentLabel: Type.Optional(Type.String()),
    }),
    swarm: Type.Object({
      knowledgeSync: Type.Optional(
        Type.Object({
          enabled: Type.Optional(Type.Boolean()),
          pushInsights: Type.Optional(Type.Boolean()),
          pullOnStartup: Type.Optional(Type.Boolean()),
          pullIntervalMinutes: Type.Optional(PositiveInteger),
        })
      ),
      sessionImport: Type.Optional(
        Type.Object({
          maxChunks: Type.Optional(PositiveInteger),
          chunkTokenBudgetPercent: Type.Optional(Percent),
        })
      ),
      beaconHost: Type.Optional(Type.String()),
      beaconPort: Type.Optional(PositiveInteger),
      beaconUseHttps: Type.Optional(Type.Boolean()),
      beaconCertPath: Type.Optional(Type.String()),
      sessionId: Type.Optional(Type.String()),
    }),
  })
);

/** Inferred type matching PartialDroneAgentConfig from drone-core. */
export type PartialDroneAgentConfigDecoded = StaticDecode<
  typeof PartialDroneAgentConfigSchema
>;

// ── Env var interpolation ────────────────────────────────────────────

/**
 * Recursively walk a parsed config object and replace `${VAR}` patterns
 * in string values with the corresponding environment variable.
 * Throws if a referenced env var is not set.
 */
export function transformEnvVars(
  value: unknown,
  source: string,
  keyPath: string = ''
): unknown {
  if (typeof value === 'string') {
    return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_, varName: string) => {
      const resolved = process.env[varName];
      if (resolved === undefined) {
        throw new Error(
          `Invalid config in ${source}: ${keyPath} references unset environment variable ${varName}.`
        );
      }
      return resolved;
    });
  }

  if (Array.isArray(value)) {
    return value.map((item, index) =>
      transformEnvVars(item, source, `${keyPath}[${index}]`)
    );
  }

  if (typeof value === 'object' && value !== null) {
    const result: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      result[k] = transformEnvVars(v, source, keyPath ? `${keyPath}.${k}` : k);
    }
    return result;
  }

  return value;
}

// ── Parse function ───────────────────────────────────────────────────

/**
 * Parse and validate a raw JSON config value against the schema.
 * Returns the decoded config with env vars interpolated.
 * Throws on invalid input with a descriptive error message.
 */
export function parseConfigWithSchema(
  raw: unknown,
  source: string
): PartialDroneAgentConfig {
  // Use Decode for strict validation (no coercion).
  // If it fails, collect all errors for a descriptive message.
  if (!Value.Check(PartialDroneAgentConfigSchema, raw)) {
    const errors = [...Value.Errors(PartialDroneAgentConfigSchema, raw)];
    if (errors.length > 0) {
      const first = errors[0];
      throw new Error(
        `Invalid config in ${source}: ${first.message} at ${first.path || 'root'}.`
      );
    }
    throw new Error(`Invalid config in ${source}: validation failed.`);
  }
  const decoded = Value.Decode(PartialDroneAgentConfigSchema, raw);
  const interpolated = transformEnvVars(decoded, source) as Record<
    string,
    unknown
  >;
  normalizeEnabledPlugins(interpolated);
  return interpolated as PartialDroneAgentConfig;
}

/**
 * Normalize a legacy `enabledPlugins` array to the override-map shape so that
 * every layer carries the map form before the config layers merge.
 */
function normalizeEnabledPlugins(decoded: Record<string, unknown>): void {
  const value = decoded.enabledPlugins;
  if (Array.isArray(value)) {
    decoded.enabledPlugins = Object.fromEntries(
      value.map(id => [id as string, true])
    );
  }
}

/**
 * Semantic validation for the providers section, run after the full config
 * merge (defaults → user → project → swarm underlays). Structural shape is
 * enforced by the schema at parse time; these are the cross-cutting rules:
 *
 * - provider ids must be non-empty and slash-free
 * - every entry must declare a protocol
 * - model aliasing must stay one level deep (chains/self-aliases warn)
 *
 * Returns errors/warnings rather than throwing so callers can surface all
 * problems at once.
 */
export function validateProviders(
  providers: Record<string, DroneProviderConfig>
): ProviderConfigValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];

  for (const [providerId, provider] of Object.entries(providers)) {
    if (providerId.length === 0 || providerId.includes('/')) {
      errors.push(
        `Provider id "${providerId}" must be non-empty and slash-free (it forms the prefix of <providerId>/<modelLocalId>).`
      );
      continue;
    }
    if (!provider.protocol || provider.protocol.trim().length === 0) {
      errors.push(
        `Provider "${providerId}" is missing required field "protocol".`
      );
      continue;
    }

    const models = provider.models ?? {};
    const declaredKeys = new Set(Object.keys(models));
    for (const [localId, entry] of Object.entries(models)) {
      const target = entry.model;
      if (target === undefined) continue;
      if (target === localId) {
        warnings.push(
          `Model "${providerId}/${localId}" aliases itself; the alias is ignored.`
        );
        continue;
      }
      if (!declaredKeys.has(target)) continue;
      const targetAlias = models[target]?.model;
      if (targetAlias !== undefined) {
        warnings.push(
          `Alias chain detected: "${providerId}/${localId}" → "${providerId}/${target}" → "${targetAlias}". Only one alias level resolves.`
        );
      }
    }
  }

  return { errors, warnings };
}

/**
 * Semantic validation for `llm.modelRoles`, run after the full config merge.
 * Structural shape (full `<providerId>/<modelLocalId>` values) is enforced by
 * the schema at parse time; these are the cross-cutting warnings:
 *
 * - a role value references a provider id with no configured entry
 * - a role name is not in the well-known list (catches typos like
 *   `summarizer` silently falling back to the active selection)
 *
 * Never fatal — an unset/misconfigured role simply falls back to the active
 * selection at resolution time.
 */
export function validateModelRoles(
  providers: Record<string, DroneProviderConfig>,
  modelRoles: Record<string, string> | undefined
): string[] {
  const warnings: string[] = [];
  if (!modelRoles) return warnings;

  for (const [role, selection] of Object.entries(modelRoles)) {
    if (!(WELL_KNOWN_MODEL_ROLES as readonly string[]).includes(role)) {
      warnings.push(
        `Model role "${role}" is not a well-known role (known: ${WELL_KNOWN_MODEL_ROLES.join(
          ', '
        )}). It will fall back to the active selection unless a plugin defines it.`
      );
    }
    const providerId = selection.slice(0, selection.indexOf('/'));
    if (!providers[providerId]) {
      warnings.push(
        `Model role "${role}" references provider "${providerId}", which has no configured entry. The role will fall back to the active selection.`
      );
    }
  }

  return warnings;
}

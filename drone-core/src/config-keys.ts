// ── Config key allowlists ──────────────────────────────────────────
//
// Canonical source of truth for drone-agent config key paths. The agent's
// config plugin validates `config.set` against KNOWN_CONFIG_KEYS, and the
// coordinator's config pipeline (coordinator → beacon → agent underlay)
// validates distributable keys against UNDERLAY_ALLOWLIST. Keeping both in
// drone-core lets every package share one definition.

/**
 * Full list of known dot-notation config key paths (for validation in
 * `config.set` and provenance tracking). Moved verbatim from the agent's
 * config plugin so the coordinator can share the same definition.
 */
export const KNOWN_CONFIG_KEYS: string[] = [
  // Top-level
  'enabledPlugins',
  'externalPlugins',
  'trustedPlugins',
  'systemPrompt',
  'activePersona',
  'ollama',
  'session',
  'lsp',
  'mcp',
  'compaction',
  'memory',
  'log',
  'promptFile',
  'search',
  // ollama.*
  'ollama.host',
  'ollama.model',
  // session.*
  'session.contextWindowTokens',
  'session.responseReserveTokens',
  'session.maxToolIterations',
  'session.promptOnToolIterationLimit',
  'session.maxToolResultTokensPercent',
  'session.maxToolBatchTokensPercent',
  'session.retry.maxRetries',
  'session.retry.maxWaitMs',
  'session.retry.promptOnError',
  'session.retry.backoffBaseMs',
  'session.retry.backoffFactor',
  'session.shutdownTimeoutMs',
  // llm.*
  'llm.active',
  'llm.reasoningLevel',
  // lsp.*
  'lsp.enabled',
  'lsp.diagnosticTokenBudget',
  'lsp.requestTimeoutMs',
  'lsp.preferExternal',
  'lsp.autoInstall',
  // mcp.*
  'mcp.enabled',
  'mcp.requestTimeoutMs',
  'mcp.retryCount',
  'mcp.retryDelayMs',
  'mcp.maxListPages',
  'mcp.maxListItems',
  'mcp.compatibilityMode',
  // compaction.*
  'compaction.enabled',
  'compaction.strategy',
  'compaction.softThresholdPercent',
  'compaction.slicePercent',
  'compaction.minTurnsToCompact',
  'compaction.summaryMaxTokens',
  'compaction.summaryBudgetPercent',
  // memory.*
  'memory.enabled',
  // log.*
  'log.enabled',
  // promptFile.*
  'promptFile.enabled',
  'promptFile.files',
  // search.*
  'search.enabled',
  'search.paths',
  // file.*
  'file.globMaxResults',
  'file.listMaxResults',
  // wakelock.enabled
  'wakelock.enabled',
  // herdr.*
  'herdr.enabled',
  'herdr.resumeCommand',
  'herdr.agentLabel',
];

/**
 * Patterns for config keys the coordinator is allowed to distribute to
 * beacons/agents as a config underlay (narrow MVP, locked decision Q7).
 *
 * - `providers.*` — any provider entry, treated as a whole-entry unit
 * - `llm.active`, `llm.reasoningLevel`
 * - `compaction.enabled`, `compaction.strategy`
 * - `session.guardrail.*` — any guardrail sub-key
 * - `mcp.servers.*` — any MCP server entry, treated as a whole-entry unit
 *
 * Matching uses `*` as a single wildcard segment (any suffix).
 */
export const UNDERLAY_ALLOWLIST: string[] = [
  'providers.*',
  'llm.active',
  'llm.reasoningLevel',
  'compaction.enabled',
  'compaction.strategy',
  'session.guardrail.*',
  'mcp.servers.*',
];

/**
 * True when `key` matches one of the UNDERLAY_ALLOWLIST patterns. A trailing
 * `.*` pattern matches any key with that prefix (and at least one following
 * segment); exact patterns match only the literal key.
 */
export function isUnderlayAllowed(key: string): boolean {
  return UNDERLAY_ALLOWLIST.some(pattern => {
    if (pattern.endsWith('.*')) {
      const prefix = pattern.slice(0, -2);
      return key.startsWith(prefix) && key.length > prefix.length;
    }
    return key === pattern;
  });
}

/**
 * Matches a whole-entry MCP server key: `mcp.servers.<id>` with no further
 * segments. A deeper key (e.g. `mcp.servers.foo.headers`) is not distributable:
 * `mcp.servers` merges one level with whole-entry replacement, so a partial
 * write would produce an entry that cannot connect.
 */
export const MCP_SERVER_ENTRY_KEY_PATTERN = /^mcp\.servers\.[^.]+$/;

/** Result of {@link checkDistributableMcpEntry}. */
export type McpEntryCheck = { ok: true } | { ok: false; reason: string };

/**
 * Validate a distributed MCP server entry. This is the ONE shared rule that
 * both the coordinator (reject at save time, HTTP 400) and the agent (skip at
 * underlay-ingest time) call, so the beacon-local config route is gated too.
 *
 * A key that is not under `mcp.servers.` passes (the caller applies the rule
 * only to MCP server rows). A distributable entry must be a whole-entry key
 * (`mcp.servers.<id>`), a JSON object, a `streamable_http` transport, and
 * carry a non-empty `url`. A stdio entry (`command`/`args`) is refused: a
 * distributed stdio entry would make every agent run a command.
 */
export function checkDistributableMcpEntry(
  key: string,
  value: unknown
): McpEntryCheck {
  if (!key.startsWith('mcp.servers.')) {
    return { ok: true };
  }
  if (!MCP_SERVER_ENTRY_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      reason:
        'an MCP server entry must be a whole entry (mcp.servers.<id>); deeper keys are not distributable',
    };
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return { ok: false, reason: 'value is not a JSON object' };
  }
  const entry = value as Record<string, unknown>;
  if ('command' in entry || 'args' in entry) {
    return {
      ok: false,
      reason:
        'stdio MCP servers are not distributable; only streamable_http servers are',
    };
  }
  if (entry.transport !== 'streamable_http') {
    return { ok: false, reason: "transport must be 'streamable_http'" };
  }
  if (typeof entry.url !== 'string' || entry.url.trim() === '') {
    return { ok: false, reason: 'url must be a non-empty string' };
  }
  return { ok: true };
}

/**
 * Wire shape of a config entry as distributed by the coordinator's /api/config
 * and consumed by the beacon's pull + the coordinator UI. `value` is always a
 * JSON string; secret entries are masked on read and never returned in full.
 */
export interface CoordinatorConfigEntry {
  key: string;
  value: string; // JSON string
  secret: boolean;
  description?: string | null;
  updatedAt: number;
}

/**
 * Matches a `${secret:NAME}` reference to a coordinator-stored secret.
 * NAME uses the same charset as environment variables ([A-Za-z0-9_]+), so
 * the receiver-side env-var resolver (which matches [A-Za-z0-9_]+ only)
 * can never confuse a secret reference with an env template — the colon
 * breaks its pattern.
 *
 * Flagged global: never use `.test()`/`.exec()` on this shared instance
 * (lastIndex state leaks between calls); build a fresh RegExp from
 * `.source` when a boolean check is needed.
 */
export const SECRET_REF_PATTERN = /\$\{secret:([A-Za-z0-9_]+)\}/g;

/**
 * Extract the stored-secret names referenced by a config value, in first-
 * occurrence order, deduplicated. Uses a fresh RegExp per call so external
 * mutation of SECRET_REF_PATTERN.lastIndex can never skew the scan.
 */
export function extractSecretRefs(value: string): string[] {
  const names = new Set<string>();
  for (const match of value.matchAll(
    new RegExp(SECRET_REF_PATTERN.source, SECRET_REF_PATTERN.flags)
  )) {
    names.add(match[1]);
  }
  return [...names];
}

/**
 * Wire shape of a config entry on the beacon-facing distribution payload
 * (coordinator `GET /api/config/distribution`): every `${secret:NAME}`
 * reference has been substituted with the real stored value. `containsSecrets`
 * marks entries whose resolved value carries secret material — beacons must
 * hold these memory-only and never persist them to disk.
 */
export interface ResolvedConfigEntry extends CoordinatorConfigEntry {
  containsSecrets: boolean;
}

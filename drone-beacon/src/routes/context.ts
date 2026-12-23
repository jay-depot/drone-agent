import type { SearchIndexer } from '../search-indexer.js';
import type { CoordinatorClient } from '../coordinator-client.js';
import type { RankingConfig } from 'drone-swarm-common';
import { defaultRankingConfig } from 'drone-swarm-common';
import { logger } from '../logger.js';
import * as db from '../db/index.js';
import { setSecretOverlay } from '../secret-overlay.js';
import { pushFragmentSyncToAllConnected } from '../ws-server.js';

// Lazy-initialized fetch wrapper that accepts the coordinator's self-signed TLS cert
let _coordinatorFetch: typeof fetch | undefined;
function coordinatorFetch(url: string, init?: RequestInit): Promise<Response> {
  const client = getCoordinatorClient();
  if (!_coordinatorFetch && client) {
    // Reuse the fetch the coordinator client already configured with the
    // pinned coordinator fingerprint and the beacon's mTLS client identity,
    // so proxied calls authenticate exactly like registerBeacon/outbox do.
    _coordinatorFetch = client.getFetch();
  }
  return (_coordinatorFetch ?? fetch)(url, init);
}

let coordinatorClient: CoordinatorClient | undefined;
let beaconHost = 'localhost';
let beaconPort = 3457;
let beaconUseHttps = false;

export { setBeaconInfo, getBeaconInfo } from '../beacon-info.js';
export type { BeaconInfo } from '../beacon-info.js';

export function setCoordinatorClient(client: CoordinatorClient | undefined) {
  coordinatorClient = client;
  // Drop the cached coordinator fetch so the next proxied call re-captures
  // it from the (possibly new) client instead of silently reusing a stale
  // pinned identity left over from a previous coordinator connection.
  _coordinatorFetch = undefined;
}

export function getCoordinatorClient(): CoordinatorClient | undefined {
  return coordinatorClient;
}

let searchIndexer: SearchIndexer | undefined;

export function setSearchIndexer(indexer: SearchIndexer | undefined) {
  searchIndexer = indexer;
}

export function getSearchIndexer(): SearchIndexer | undefined {
  return searchIndexer;
}

let rankingConfig: RankingConfig = defaultRankingConfig();

/**
 * Ranking is beacon-global: it is a property of the corpus, not of the agent
 * asking. Set once at startup from the server config file.
 */
export function setRankingConfig(config: RankingConfig): void {
  rankingConfig = config;
}

export function getRankingConfig(): RankingConfig {
  return rankingConfig;
}

export function setBeaconAddress(host: string, port: number) {
  beaconHost = host;
  beaconPort = port;
}

export function setBeaconUseHttps(useHttps: boolean) {
  beaconUseHttps = useHttps;
}

export function getBeaconUrl(): string {
  const scheme = beaconUseHttps ? 'https' : 'http';
  return `${scheme}://${beaconHost}:${beaconPort}`;
}

/**
 * Route a coordinator API path onto the coordinator's /api prefix. The
 * coordinator mounts every API route under /api (registerRoutes prefix), so a
 * proxy path must be prefixed — proxying bare /wiki/... previously hit the SPA
 * fallback (index.html 200) instead of the route, which then broke res.json()
 * into a beacon 500. Idempotent for paths that already carry /api.
 */
export function coordinatorApiPath(path: string): string {
  return path.startsWith('/api') ? path : `/api${path}`;
}

/**
 * Low-level coordinator fetch shared by every proxy. Returns null when no
 * coordinator client is configured; throws on transport failure. Fastify
 * rejects an empty body when the JSON content-type is set
 * (FST_ERR_CTP_EMPTY_JSON_BODY — the same behavior the outbox flusher works
 * around), so the content-type header and the body are sent only together.
 */
async function fetchCoordinator(
  method: string,
  path: string,
  body?: unknown
): Promise<Response | null> {
  const client = getCoordinatorClient();
  if (!client) {
    return null;
  }
  const url = `${client.getBaseUrl()}${coordinatorApiPath(path)}`;
  return coordinatorFetch(url, {
    method,
    headers: body != null ? { 'Content-Type': 'application/json' } : undefined,
    body: body != null ? JSON.stringify(body) : undefined,
  });
}

/**
 * Shared coordinator proxy used by every proxied route (insights,
 * principles, wiki). Collapses every failure to `null` — callers that need
 * the coordinator's real error should use `proxyToCoordinatorDetailed`
 * instead.
 */
async function proxyCall(
  method: string,
  path: string,
  body?: unknown
): Promise<unknown> {
  const res = await fetchCoordinator(method, path, body);
  if (!res || !res.ok) return null;
  return res.json();
}

// Proxy insight/principle requests to coordinator
export const proxyToCoordinator = proxyCall;

// Proxy wiki requests to coordinator
export const proxyWikiToCoordinator = proxyCall;

/** Maximum length of a non-JSON coordinator error body forwarded to callers. */
const ERROR_BODY_MAX_CHARS = 500;

/**
 * Read a non-2xx coordinator body for forwarding. A JSON object is passed
 * through untouched (the coordinator's own `{ error }` shape reaches the
 * caller verbatim); anything else becomes `{ error }` keyed on the raw text
 * so downstream readers that look for `error` still find a message.
 */
async function readErrorBody(res: Response): Promise<unknown> {
  let text: string;
  try {
    text = await res.text();
  } catch {
    return { error: `Coordinator error (HTTP ${res.status})` };
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    if (parsed && typeof parsed === 'object') return parsed;
  } catch {
    // Not JSON — fall through to the text fallback.
  }
  const trimmed = text.trim();
  if (!trimmed) {
    return { error: `Coordinator error (HTTP ${res.status})` };
  }
  return { error: trimmed.slice(0, ERROR_BODY_MAX_CHARS) };
}

export interface CoordinatorProxyResult {
  /** True iff a coordinator HTTP response was received (any status). */
  responded: boolean;
  /** Coordinator status (present iff `responded`). */
  status?: number;
  /** Parsed 2xx body, or `{ error }` for a non-2xx body. */
  body?: unknown;
}

/**
 * Detailed coordinator proxy: surfaces the coordinator's real status and
 * body instead of collapsing every failure to `null`. Never throws —
 * `responded: false` means no coordinator response existed at all (no client
 * configured, or transport failure).
 */
export async function proxyToCoordinatorDetailed(
  method: string,
  path: string,
  body?: unknown
): Promise<CoordinatorProxyResult> {
  let res: Response | null;
  try {
    res = await fetchCoordinator(method, path, body);
  } catch {
    return { responded: false };
  }
  if (!res) return { responded: false };
  if (res.ok) {
    return { responded: true, status: res.status, body: await res.json() };
  }
  return {
    responded: true,
    status: res.status,
    body: await readErrorBody(res),
  };
}

// Exported function for periodic sync (called from index.ts)
export async function triggerCoordinatorSync(): Promise<{
  success: boolean;
  synced?: {
    personas: number;
    skills: number;
    macros: number;
    knowledge: number;
    fragments: number;
    configs: number;
  };
  error?: string;
}> {
  const client = getCoordinatorClient();
  if (!client) {
    return { success: false, error: 'Coordinator not configured' };
  }

  try {
    const personas = await client.fetchPersonas();
    for (const p of personas) {
      db.upsertPersonaFromCoordinator(p);
    }
    const skills = await client.fetchSkills();
    for (const s of skills) {
      db.upsertSkillFromCoordinator(s);
    }

    // Owned-skill reconcile: persona/skill sync is upsert-only, so a persona
    // deleted on the coordinator would otherwise leave its owned skills on the
    // beacon forever. Drop owned rows whose owner is no longer advertised.
    db.deleteOwnedSkillsNotIn(new Set(personas.map(p => p.id)));

    // Same for coordinator-scoped global skills, but only when the pull
    // succeeded and returned a non-empty set — never wipe on an empty or
    // failed fetch (mirrors the knowledge-cache guard below).
    if (skills.length > 0) {
      db.deleteCoordinatorGlobalSkillsNotIn(
        new Set(skills.filter(s => s.personaId === null).map(s => s.id))
      );
    }

    const macros = await client.fetchMacros();
    for (const macro of macros) {
      db.upsertMacroFromCoordinator(macro);
    }
    if (macros.length > 0) {
      db.deleteCoordinatorMacrosNotIn(new Set(macros.map(m => m.id)));
    }

    // Sync knowledge from coordinator
    let knowledgeCount = 0;
    try {
      const knowledge = await client.pullKnowledge();
      if (knowledge.length > 0) {
        db.replaceKnowledgeCache(knowledge);
        knowledgeCount = knowledge.length;
      }
    } catch (err) {
      logger.warn(`Knowledge sync failed: ${err}`);
    }

    // Mirror coordinator-scoped fragments wholesale; fan out a resync to
    // connected agents when the merged set changed.
    let fragmentCount = 0;
    try {
      const hashBefore = db.mergedContentHash();
      const fragments = await client.fetchCoordinatorFragments();
      db.replaceCoordinatorFragments(fragments);
      fragmentCount = fragments.length;
      if (db.mergedContentHash() !== hashBefore) {
        pushFragmentSyncToAllConnected();
      }
    } catch (err) {
      logger.warn(`Fragment mirror sync failed: ${err}`);
    }

    // Pull coordinator config entries as the swarm underlay. Non-secret
    // entries persist to beacon_config as scope='swarm'; beacon-local entries
    // keep precedence. Entries carrying resolved secret values
    // (`containsSecrets`) are held memory-only and never persisted — a
    // beacon compromise at rest yields zero secret material. On throw, BOTH
    // stores are left untouched (no partial update).
    //
    // Treat an EMPTY distribution as "no news", not "delete everything".
    // `getCoordinatorDistribution()` returns `[]` (rather than throwing) when
    // the swarm is not ready — the same soft gate every `fetchX` uses — and
    // the boot sync races ahead of approval (registration is fire-and-forget
    // and approval polling is independent). Replacing the stores with nothing
    // there would erase a secret overlay that only a successful sync can
    // refill, so the agent would run with no injected credentials until the
    // next 5-minute sync landed. Mirrors the `skills.length > 0` /
    // `macros.length > 0` / `knowledge.length > 0` guards above.
    let configCount = 0;
    try {
      const configs = await client.getCoordinatorDistribution();
      if (configs.length > 0) {
        db.replaceSwarmConfig(configs.filter(e => !e.containsSecrets));
        setSecretOverlay(configs.filter(e => e.containsSecrets));
        configCount = configs.length;
      }
    } catch (err) {
      logger.warn(`Coordinator config sync failed: ${err}`);
    }

    logger.info(
      `Synced ${personas.length} personas, ${skills.length} skills, ${macros.length} macros, ${knowledgeCount} knowledge entries, ${fragmentCount} fragments, and ${configCount} config entries from coordinator`
    );
    return {
      success: true,
      synced: {
        personas: personas.length,
        skills: skills.length,
        macros: macros.length,
        knowledge: knowledgeCount,
        fragments: fragmentCount,
        configs: configCount,
      },
    };
  } catch (err) {
    logger.error(err, 'Sync failed');
    return {
      success: false,
      error: err instanceof Error ? err.message : 'Unknown error',
    };
  }
}

// Query interfaces
export interface MemoryQuery {
  namespace?: string;
  includeExpired?: string;
}

export interface SpawnQuery {
  status?: string;
}

export interface EventQuery {
  agentId?: string;
  eventType?: string;
  since?: string;
  limit?: string;
}

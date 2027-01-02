import fastify from 'fastify';
import '@fastify/websocket';
import { pathToFileURL } from 'node:url';
import {
  defaultRankingConfig,
  defaultWikiIndexConfig,
  loadConfigFile,
  mergeConfig,
  type EmbeddingConfig,
  type RankingConfig,
  type ServerConfigFile,
  type SessionEndTrigger,
  type SpawnRootsConfig,
  type WikiIndexConfig,
} from 'drone-swarm-common';
import { initEmbedding, resolveEmbeddingSpec } from './embedding-init.js';
import { defaultEmbeddingConfig } from './embedding/configure.js';
import { SearchIndexer } from './search-indexer.js';
import { WikiIndexer } from './wiki-indexer.js';
import {
  runWikiIndexCycle,
  setWikiIndexer,
  setWikiReindexDebounceMs,
} from './wiki-index-support.js';
import os from 'node:os';
import path from 'path';
import fs from 'fs';
import {
  initDatabase,
  closeDatabase,
  cleanupExpiredMemories,
  backfillVecChunks,
  backfillBqVecChunks,
  backfillPersonaMetadata,
} from './db/index.js';
import {
  registerRoutes,
  setCoordinatorClient,
  setBeaconAddress,
  setBeaconUseHttps,
  setBeaconInfo,
  triggerCoordinatorSync,
  setSearchIndexer,
  setRankingConfig,
} from './routes/index.js';
import {
  createCoordinatorClient,
  type CoordinatorClient,
  type CoordinatorClientOptions,
  setOutboxEnabled,
} from './coordinator-client.js';
import { createOutboxFlusher } from './outbox-flusher.js';
import {
  createSessionKeyHolder,
  type SessionKeyHolder,
} from 'drone-swarm-common';
import { setSessionKeyDisplaced } from './beacon-info.js';
import { resolveDroneExecutable } from 'drone-core';
import {
  initCoordinatorTrust,
  getCoordinatorCertPem,
  createApprovalHandler,
  setBeaconApproved,
  isBeaconApproved,
  isCoordinatorTrusted,
  reloadCoordinatorTrust,
} from './coordinator-trust.js';
import {
  startBeaconRegistration,
  type BeaconRegistration,
} from './registration.js';
import { announceFingerprint } from './fingerprint-announce.js';
import {
  initSpawner,
  cleanupAllSpawns,
  type SpawnerConfig,
} from './spawner.js';
import {
  initSpawnRoots,
  rescanSpawnRoots,
  setSpawnRootsChangeListener,
} from './spawn-roots.js';
import * as wsServer from './ws-server.js';
import {
  startCoordinatorWsClient,
  setCoordinatorTlsIdentityProvider,
} from './coordinator-ws.js';
import {
  startFragmentTtlSweep,
  stopFragmentTtlSweep,
} from './fragments-sweep.js';
import { startSpawnReconcile, stopSpawnReconcile } from './spawn-reconcile.js';
import { startAgentReaper, stopAgentReaper } from './agent-reaper.js';
import { logger } from './logger.js';
import { configureSessionEndHook } from './session-end.js';
import {
  loadOrCreateTlsIdentity,
  getTlsOptions,
  setTlsLogger,
} from 'drone-swarm-common/tls';
import {
  loadOrCreateIdentity,
  resolveBeaconId,
  DEFAULT_COORDINATOR_PORT,
  DEFAULT_COORDINATOR_USE_HTTPS,
  DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS,
  redeemPreApprovalToken,
  type RedeemPreApprovalTokenOptions,
} from 'drone-swarm-common';
import { setKnowledgeBaseDir } from 'drone-swarm-common/wiki-storage';

const DEFAULT_PORT = 3457;
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_CONFIG_DIR = path.join(os.homedir(), '.drone-beacon');
const DEFAULT_DB_FILENAME = 'drone-beacon.db';
const DEFAULT_SPAWN_AGENT_PATH = 'drone-agent';
const DEFAULT_SPAWN_TIMEOUT_MS = 30000;
const DEFAULT_MAX_CONCURRENT_SPAWNS = 10;
const DEFAULT_SYNC_INTERVAL_MINUTES = 5;
const DEFAULT_RATE_LIMIT_MAX = 1000;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60000;
const DEFAULT_COMMAND_TIMEOUT_MS = 300000;

function readBoolEnv(name: string, fallback: boolean): boolean {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  if (raw === 'true' || raw === '1') return true;
  if (raw === 'false' || raw === '0') return false;
  console.warn(`Ignoring ${name}="${raw}" (expected true or false).`);
  return fallback;
}

interface Config {
  port: number;
  host: string;
  configDir: string;
  dbPath: string;
  preApprovalTokenPath?: string;
  coordinatorHost?: string;
  coordinatorPort?: number;
  coordinatorUseHttps: boolean;
  beaconId?: string;
  beaconName: string;
  useHttps: boolean;
  spawnAgentPath: string;
  spawnTimeoutMs: number;
  maxConcurrentSpawns: number;
  syncIntervalMinutes: number;
  rateLimitMax: number;
  rateLimitWindowMs: number;
  sessionEnd?: SessionEndTrigger;
  spawnRoots?: SpawnRootsConfig;
  embedding?: EmbeddingConfig;
  ranking?: RankingConfig;
  wikiIndex?: WikiIndexConfig;
}

export async function parseArgs(): Promise<Config> {
  const args = process.argv.slice(2);
  let fileConfig: ServerConfigFile | undefined;
  const flagOverrides: { port?: number; host?: string; dbPath?: string } = {};
  const config: Config = {
    port: DEFAULT_PORT,
    host: DEFAULT_HOST,
    configDir: DEFAULT_CONFIG_DIR,
    dbPath: path.join(DEFAULT_CONFIG_DIR, DEFAULT_DB_FILENAME),
    beaconName: 'default-beacon',
    spawnAgentPath: DEFAULT_SPAWN_AGENT_PATH,
    spawnTimeoutMs: DEFAULT_SPAWN_TIMEOUT_MS,
    maxConcurrentSpawns: DEFAULT_MAX_CONCURRENT_SPAWNS,
    syncIntervalMinutes: DEFAULT_SYNC_INTERVAL_MINUTES,
    rateLimitMax: DEFAULT_RATE_LIMIT_MAX,
    rateLimitWindowMs: DEFAULT_RATE_LIMIT_WINDOW_MS,
    wikiIndex: defaultWikiIndexConfig(),
    // COORDINATOR_HOST/PORT are read from the environment (docker compose
    // sets them); CLI flags override below.
    coordinatorHost: process.env.COORDINATOR_HOST,
    coordinatorPort: process.env.COORDINATOR_PORT
      ? parseInt(process.env.COORDINATOR_PORT, 10)
      : undefined,
    coordinatorUseHttps: readBoolEnv(
      'COORDINATOR_HTTPS',
      DEFAULT_COORDINATOR_USE_HTTPS
    ),
    useHttps: process.env.BEACON_HTTPS === 'true',
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--port' && i + 1 < args.length) {
      config.port = parseInt(args[++i], 10);
      flagOverrides.port = config.port;
    } else if (arg === '--config-file' && i + 1 < args.length) {
      const filePath = args[++i];
      try {
        fileConfig = await loadConfigFile(filePath);
      } catch (err) {
        console.error(String(err));
        process.exit(1);
      }
    } else if (arg === '--host' && i + 1 < args.length) {
      config.host = args[++i];
      flagOverrides.host = config.host;
    } else if (arg === '--db' && i + 1 < args.length) {
      config.dbPath = args[++i];
      flagOverrides.dbPath = config.dbPath;
    } else if (arg === '--config-dir' && i + 1 < args.length) {
      config.configDir = args[++i];
      config.dbPath = path.join(config.configDir, DEFAULT_DB_FILENAME);
      flagOverrides.dbPath = config.dbPath;
    } else if (arg === '--coordinator-host' && i + 1 < args.length) {
      config.coordinatorHost = args[++i];
    } else if (arg === '--coordinator-port' && i + 1 < args.length) {
      config.coordinatorPort = parseInt(args[++i], 10);
    } else if (arg === '--coordinator-https') {
      config.coordinatorUseHttps = true;
    } else if (arg === '--no-coordinator-https') {
      config.coordinatorUseHttps = false;
    } else if (arg === '--id' && i + 1 < args.length) {
      config.beaconId = args[++i];
    } else if (arg === '--name' && i + 1 < args.length) {
      config.beaconName = args[++i];
    } else if (arg === '--https') {
      config.useHttps = true;
    } else if (arg === '--no-https') {
      config.useHttps = false;
    } else if (arg === '--spawn-agent-path' && i + 1 < args.length) {
      config.spawnAgentPath = args[++i];
    } else if (arg === '--spawn-timeout-ms' && i + 1 < args.length) {
      config.spawnTimeoutMs = parseInt(args[++i], 10);
    } else if (arg === '--max-concurrent-spawns' && i + 1 < args.length) {
      config.maxConcurrentSpawns = parseInt(args[++i], 10);
    } else if (arg === '--sync-interval-minutes' && i + 1 < args.length) {
      config.syncIntervalMinutes = parseInt(args[++i], 10);
    } else if (arg === '--rate-limit-max' && i + 1 < args.length) {
      config.rateLimitMax = parseInt(args[++i], 10);
    } else if (arg === '--rate-limit-window-ms' && i + 1 < args.length) {
      config.rateLimitWindowMs = parseInt(args[++i], 10);
    } else if (arg === '--pre-approval-token-path' && i + 1 < args.length) {
      config.preApprovalTokenPath = args[++i];
    } else if (arg.startsWith('--pre-approval-token-path=')) {
      config.preApprovalTokenPath = arg.slice(
        '--pre-approval-token-path='.length
      );
    } else if (arg === '--help' || arg === '-h') {
      console.log(
        `\ndrone-beacon [options]\n\nOptions:\n  --port <n>                   Port to listen on (default: ${DEFAULT_PORT})\n  --host <h>                   Host to bind to (default: ${DEFAULT_HOST})\n  --config-dir <dir>           Configuration directory (default: ${DEFAULT_CONFIG_DIR})\n  --db <path>                  Path to SQLite database (default: <config-dir>/${DEFAULT_DB_FILENAME})\n  --coordinator-host <h>       Host of the coordinator to connect to\n  --coordinator-port <n>       Port of the coordinator (default: ${DEFAULT_COORDINATOR_PORT})\n  --coordinator-https          Use HTTPS for the coordinator connection (default)\n  --no-coordinator-https       Use plain HTTP for the coordinator connection\n  --pre-approval-token-path <path>  Redeem a coordinator pre-approval token at startup\n  --id <id>                    Beacon ID (auto-generated by default)\n  --name <name>                Beacon name (default: default-beacon)\n  --https                      Enable HTTPS server\n  --no-https                   Disable HTTPS server (default)\n  --spawn-agent-path <path>    Path to drone-agent binary (default: ${DEFAULT_SPAWN_AGENT_PATH})\n  --spawn-timeout-ms <n>       Timeout for agent to connect (default: ${DEFAULT_SPAWN_TIMEOUT_MS})\n  --max-concurrent-spawns <n>  Max concurrent spawned agents (default: ${DEFAULT_MAX_CONCURRENT_SPAWNS})\n  --sync-interval-minutes <n>  Interval for periodic coordinator sync (default: ${DEFAULT_SYNC_INTERVAL_MINUTES})\n\n  --config-file <path>         Load settings from a JSON config file (flags override file values)\n                               The file may set a wikiIndex block: sweepIntervalMs,\n                               pacingMs and writeReindexDebounceMs.\n  --help                       Show this help message\n      `
      );
      process.exit(0);
    } else {
      console.warn(`Ignoring unknown argument: ${arg}`);
    }
  }

  if (fileConfig) {
    const merged = mergeConfig<ServerConfigFile>(fileConfig, flagOverrides);
    config.port = (merged.port as number) ?? config.port;
    config.host = (merged.host as string) ?? config.host;
    config.dbPath = (merged.dbPath as string) ?? config.dbPath;
    if (merged.sessionEnd !== undefined) {
      config.sessionEnd = merged.sessionEnd as SessionEndTrigger;
    }
    if (merged.spawnRoots !== undefined) {
      config.spawnRoots = merged.spawnRoots as SpawnRootsConfig;
    }
    if (merged.embedding !== undefined) {
      config.embedding = merged.embedding as EmbeddingConfig;
    }
    if (merged.ranking !== undefined) {
      // Merge over the defaults rather than replacing the block wholesale: a
      // config file that sets only `topK` must not leave `minScore` or
      // `keywordBoost` undefined.
      const defaults = defaultRankingConfig();
      const provided = merged.ranking as Partial<RankingConfig>;
      config.ranking = {
        ...defaults,
        ...provided,
        anchors: {
          ...defaults.anchors,
          ...provided.anchors,
        } as RankingConfig['anchors'],
      };
    }
    if (merged.wikiIndex !== undefined) {
      // Merge over the defaults so a config file that sets only one knob does
      // not leave the others undefined.
      config.wikiIndex = {
        ...defaultWikiIndexConfig(),
        ...(merged.wikiIndex as Partial<WikiIndexConfig>),
      };
    }
  }

  if (config.coordinatorHost && !config.coordinatorPort) {
    config.coordinatorPort = DEFAULT_COORDINATOR_PORT;
  }

  return config;
}

/**
 * Run the one-shot pre-approval bootstrap and exit. A successful redemption
 * exits 0; any failure exits 1. The process must NOT continue serving after
 * this, so the operator must remove `--pre-approval-token-path` from the unit
 * once the token is redeemed: the coordinator burns the token on first use, so
 * every later start re-reads the file and fails with 409 TOKEN_ALREADY_BURNED.
 */
export async function redeemPreApprovalOrExit(
  opts: RedeemPreApprovalTokenOptions
): Promise<void> {
  try {
    await redeemPreApprovalToken(opts);
  } catch (err) {
    logger.error(
      `Pre-approval failed: ${err instanceof Error ? err.message : String(err)}`
    );
    process.exit(1);
    return;
  }
  logger.info('Pre-approval complete. Exiting.');
  process.exit(0);
}

/**
 * Reload the coordinator trust state on SIGHUP. A running beacon holds the
 * keys it read at startup; a one-shot `--pre-approval-token-path` redemption
 * can rewrite the identity, the TLS identity and the pinned coordinator
 * certificate under it. SIGHUP re-reads all three at once so the operator can
 * pick them up immediately (systemctl reload / kill -HUP) instead of waiting
 * out a reconnect backoff.
 */
export function installCoordinatorReloadSignalHandler(): void {
  process.on('SIGHUP', () => {
    void reloadCoordinatorTrust()
      .then(snapshot => {
        if (snapshot) {
          logger.info(
            `Coordinator trust reloaded on SIGHUP (pin ${snapshot.coordinatorCertPem ? 'present' : 'absent'})`
          );
        }
      })
      .catch(err => {
        logger.warn(`Coordinator trust reload on SIGHUP failed: ${err}`);
      });
  });
}

export async function main() {
  process.on('unhandledRejection', reason => {
    logger.error(reason, 'Unhandled rejection; exiting');
    process.exit(1);
  });
  process.on('uncaughtException', err => {
    logger.error(err, 'Uncaught exception; exiting');
    process.exit(1);
  });

  const config = await parseArgs();

  // Resolve a stable beacon id: an explicit --id wins, else reuse the id the
  // identity file already holds, else mint one. This keeps the keypair stable
  // across restarts (the identity file is keyed on the id).
  const beaconId = await resolveBeaconId(config.beaconId, config.configDir);

  if (config.sessionEnd) {
    configureSessionEndHook({
      trigger: config.sessionEnd,
      beaconId,
      commandTimeoutMs:
        config.sessionEnd.type === 'command' &&
        config.sessionEnd.commandTimeoutMs !== undefined
          ? config.sessionEnd.commandTimeoutMs
          : DEFAULT_COMMAND_TIMEOUT_MS,
    });
    logger.info('Session-end hook configured');
  }

  const beaconProtocol = config.useHttps ? 'https' : 'http';
  const coordinatorProtocol = config.coordinatorUseHttps ? 'https' : 'http';

  logger.info(`Starting drone-beacon on ${config.host}:${config.port}`);
  logger.info(`Configuration directory: ${config.configDir}`);
  logger.info(`Database path: ${config.dbPath}`);
  logger.info(`Beacon protocol: ${beaconProtocol.toUpperCase()}`);
  logger.info(`Coordinator protocol: ${coordinatorProtocol.toUpperCase()}`);

  // Ensure config directory exists
  fs.mkdirSync(config.configDir, { recursive: true });

  const embeddingConfig = config.embedding ?? defaultEmbeddingConfig();
  const embeddingSpec = resolveEmbeddingSpec(embeddingConfig);

  // Initialize database at the model's vector width.
  initDatabase(config.dbPath, embeddingSpec.dimensions);

  // Build the embedding provider. A backend failure disables search but does
  // not stop the beacon.
  const embedding =
    embeddingConfig.enabled !== false
      ? await initEmbedding(
          embeddingConfig,
          path.join(config.configDir, 'embedding-models')
        )
      : null;
  if (embedding) {
    logger.info(`Embedding provider ready: ${embedding.fingerprint}`);
  } else {
    logger.warn(
      'Embedding provider disabled; search endpoints will return 503'
    );
  }

  const repairedPersonas = backfillPersonaMetadata();
  if (repairedPersonas > 0) {
    logger.info(`Persona metadata: backfilled ${repairedPersonas} row(s)`);
  }
  const backfilled = backfillVecChunks();
  if (backfilled > 0) {
    logger.info(`Search index: backfilled ${backfilled} chunk(s) into vec0`);
  }
  const backfilledBq = backfillBqVecChunks();
  if (backfilledBq > 0) {
    logger.info(
      `Search index: backfilled ${backfilledBq} chunk signature(s) into vec_chunks_bq`
    );
  }
  // Initialize search indexer
  const searchIndexer = new SearchIndexer(
    embedding?.provider,
    5 * 60 * 1000,
    embedding?.fingerprint ?? ''
  );
  setSearchIndexer(searchIndexer);
  searchIndexer.startPeriodicSweep();

  // Ranking is beacon-global; set it before any route can serve a retrieval.
  setRankingConfig(config.ranking ?? defaultRankingConfig());

  // Initialize wiki indexer over the merged (beacon + coordinator) corpus
  const wiki = config.wikiIndex ?? defaultWikiIndexConfig();
  const wikiIndexer = new WikiIndexer(
    embedding?.provider,
    wiki.sweepIntervalMs,
    embedding?.fingerprint ?? '',
    wiki.pacingMs
  );
  setWikiIndexer(wikiIndexer);
  setWikiReindexDebounceMs(wiki.writeReindexDebounceMs);
  wikiIndexer.startPeriodicSweep(() => runWikiIndexCycle(wikiIndexer));
  // Initialize wiki storage under config dir
  setKnowledgeBaseDir(path.join(config.configDir, 'knowledge-base'));

  // Load or create beacon identity (Ed25519 keypair)
  const identity = await loadOrCreateIdentity(beaconId, config.configDir);
  logger.info(
    `Beacon identity loaded (public key: ${identity.publicKeyHex.slice(0, 16)}...)`
  );

  // Set TLS logger
  setTlsLogger(logger);

  // Load or create TLS certificate
  const tlsIdentity = await loadOrCreateTlsIdentity(config.configDir);
  logger.info(`TLS certificate fingerprint: ${tlsIdentity.fingerprint}`);

  // Initialize spawner
  const resolvedSpawnAgentPath = await resolveDroneExecutable({
    commandName: config.spawnAgentPath,
  });

  const spawnerConfig: SpawnerConfig = {
    agentPath: resolvedSpawnAgentPath,
    timeoutMs: config.spawnTimeoutMs,
    maxConcurrentSpawns: config.maxConcurrentSpawns,
    beaconHost: config.host === '0.0.0.0' ? 'localhost' : config.host,
    beaconPort: config.port,
    useHttps: config.useHttps,
    beaconCertPath: path.join(config.configDir, 'beacon-cert.pem'),
  };
  initSpawner(spawnerConfig);
  logger.info(
    `Spawner configured: path=${resolvedSpawnAgentPath}, timeout=${config.spawnTimeoutMs}ms, max=${config.maxConcurrentSpawns}`
  );

  // Initialize spawn roots (decision 8). When configured, the beacon
  // advertises its whitelisted working directories to the coordinator and
  // enforces the whitelist at spawn time.
  if (config.spawnRoots) {
    await initSpawnRoots(config.spawnRoots);
  }

  // Set beacon address for routes
  setBeaconAddress(
    config.host === '0.0.0.0' ? 'localhost' : config.host,
    config.port
  );
  setBeaconUseHttps(config.useHttps);

  setBeaconInfo({
    id: beaconId,
    name: config.beaconName,
    coordinatorHost: config.coordinatorHost ?? null,
    coordinatorPort: config.coordinatorPort ?? null,
  });

  // Set up coordinator client if configured
  let coordinatorClient: CoordinatorClient | undefined;
  let sessionKeyHolder: SessionKeyHolder | undefined;
  let registration: BeaconRegistration | undefined;
  if (config.coordinatorHost && config.coordinatorPort) {
    const coordinatorBase = `${config.coordinatorUseHttps ? 'https' : 'http'}://${config.coordinatorHost}:${config.coordinatorPort}`;

    if (config.preApprovalTokenPath) {
      const redeemOptions: RedeemPreApprovalTokenOptions = {
        coordinatorUrl: coordinatorBase,
        dataDir: config.configDir,
        id: beaconId,
        name: config.beaconName,
        tokenPath: config.preApprovalTokenPath,
        identityFilename: 'beacon-identity.json',
        tlsServiceName: 'beacon',
        host: config.host === '0.0.0.0' ? 'localhost' : config.host,
        port: config.port,
      };
      await redeemPreApprovalOrExit(redeemOptions);
      return;
    }

    await initCoordinatorTrust({
      configDir: config.configDir,
      coordinatorUrl: coordinatorBase,
      coordinatorHost: config.coordinatorHost,
    });

    // ADR 333: with an HTTPS coordinator link, present a RAM-only session key
    // as the mTLS identity. The holder is created up-front (empty) and filled
    // by start() below, before the reverse-channel socket opens and before
    // registration (D6). Per-request readers (pinned fetch, WS reconnect)
    // read the holder's `current` object, so a reissue presents without
    // re-wiring. On plain HTTP the node claims its id instead (ADR 257).
    sessionKeyHolder = config.coordinatorUseHttps
      ? createSessionKeyHolder({
          nodeId: beaconId,
          identity,
          issue: (csrPem, sig, timestamp) =>
            coordinatorClient!.issueClientCert(csrPem, sig, timestamp),
          onDisplaced: () => setSessionKeyDisplaced(Date.now()),
        })
      : undefined;

    const coordinatorClientOptions: CoordinatorClientOptions = {
      identity,
      tlsIdentity,
      clientCert: sessionKeyHolder?.current,
      useHttps: config.coordinatorUseHttps,
      expectedCoordinatorCertPem: getCoordinatorCertPem(),
      timeoutMs: DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS,
      onUnauthorized: () => void sessionKeyHolder?.reissue(),
    };

    coordinatorClient = createCoordinatorClient(
      {
        host: config.coordinatorHost,
        port: config.coordinatorPort,
        beaconId,
        beaconName: config.beaconName,
      },
      coordinatorClientOptions
    );

    setCoordinatorClient(coordinatorClient);

    // Issue the session key BEFORE opening the reverse channel and before
    // registration (ADR 333 D6). Fail-soft: a pending node reissues on the
    // holder's renewal timer.
    if (sessionKeyHolder) {
      await sessionKeyHolder.start();
    }

    // Start the reverse-channel WebSocket client so the coordinator can push
    // spawn/message commands to this beacon (instead of calling it inbound).
    // The TLS-identity provider reads the session-key holder live, so a
    // reconnect presents the current key rather than the startup snapshot.
    setCoordinatorTlsIdentityProvider(
      () => sessionKeyHolder?.current ?? tlsIdentity
    );
    startCoordinatorWsClient(
      coordinatorBase,
      sessionKeyHolder?.current ?? tlsIdentity
    );

    registration = startBeaconRegistration({
      registerBeacon: () => coordinatorClient!.registerBeacon(identity),
      pollForApproval: () => coordinatorClient!.pollForApproval(),
      announceFingerprint: () => announceFingerprint(),
      // Approval opens the sync gate; pull immediately on the pending ->
      // approved edge so the gate opening and the swarm data landing are the
      // same event, instead of waiting out a full sync interval.
      setApproved: createApprovalHandler({
        setApproved: setBeaconApproved,
        isApproved: isBeaconApproved,
        onApproved: () => {
          void triggerCoordinatorSync().catch(err => {
            logger.warn(`Post-approval sync failed: ${err}`);
          });
        },
      }),
      isTrusted: isCoordinatorTrusted,
      logger,
    });
    registration.start();
  }

  // Create Fastify instance
  // For HTTPS, pass the cert/key in the constructor's https property.
  // Fastify's https option creates an HTTP/2 secure server when allowHTTP1
  // is set, and the TLS options must be provided here (not in listen()).
  const app = fastify({
    logger: {
      level: process.env.LOG_LEVEL || 'info',
    },
    ...(config.useHttps
      ? { https: { allowHTTP1: true, ...getTlsOptions(tlsIdentity) } }
      : {}),
  });

  // Register rate limiting (permissive defaults; configurable via CLI flags)
  await app.register(import('@fastify/rate-limit'), {
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindowMs,
  });

  // Register routes
  await registerRoutes(app);

  // Register WebSocket server with local-only enforcement
  await wsServer.registerWebSocketServer(app, { enforceLocalOnly: true });
  wsServer.startMessageCleanup();
  startFragmentTtlSweep();
  // Boot-only: after a grace window, downgrade spawn rows that neither
  // reconnected nor left a live process behind a restart.
  startSpawnReconcile();
  startAgentReaper();

  // Start periodic TTL cleanup
  const cleanupInterval = setInterval(() => {
    try {
      cleanupExpiredMemories();
    } catch (err) {
      logger.error(err, 'TTL cleanup failed');
    }
  }, 60000);

  // Start periodic coordinator sync if configured
  let syncInterval: NodeJS.Timeout | undefined;
  let outboxFlusher: ReturnType<typeof createOutboxFlusher> | undefined;
  if (coordinatorClient) {
    const syncIntervalMs = config.syncIntervalMinutes * 60 * 1000;
    logger.info(
      `Starting periodic coordinator sync every ${config.syncIntervalMinutes} minutes`
    );

    try {
      await triggerCoordinatorSync();
    } catch (err) {
      logger.warn(`Initial sync failed: ${err}`);
    }

    syncInterval = setInterval(async () => {
      try {
        await triggerCoordinatorSync();
      } catch (err) {
        logger.warn(`Periodic sync failed: ${err}`);
      }
    }, syncIntervalMs);
  }

  // Periodic spawn-roots re-scan: re-expand globs and re-advertise to the
  // coordinator so newly-created project dirs become available without a
  // beacon restart. Runs on the same interval as the coordinator sync.
  let spawnRootsRescanInterval: NodeJS.Timeout | undefined;
  if (config.spawnRoots) {
    setSpawnRootsChangeListener(() => {
      coordinatorClient?.registerBeacon(identity).catch(err => {
        logger.warn(`Failed to re-advertise spawn roots: ${err}`);
      });
    });
    const rescanMs = config.syncIntervalMinutes * 60 * 1000;
    spawnRootsRescanInterval = setInterval(() => {
      void rescanSpawnRoots().catch(err => {
        logger.warn(`Spawn roots re-scan failed: ${err}`);
      });
    }, rescanMs);
    logger.info(
      `Spawn roots re-scan scheduled every ${config.syncIntervalMinutes} minutes`
    );
  }

  if (coordinatorClient) {
    setOutboxEnabled(true);
    outboxFlusher = createOutboxFlusher({
      getBaseUrl: () => coordinatorClient?.getBaseUrl(),
      tlsIdentity: sessionKeyHolder?.current ?? tlsIdentity,
      expectedCoordinatorCertPem: getCoordinatorCertPem(),
      timeoutMs: DEFAULT_COORDINATOR_REQUEST_TIMEOUT_MS,
      onUnauthorized: () => void sessionKeyHolder?.reissue(),
      intervalMs: Math.min(config.syncIntervalMinutes * 60 * 1000, 60000),
    });
    outboxFlusher.start();
    logger.info('Outbox flusher started');
  }

  // Graceful shutdown
  const shutdown = async () => {
    logger.info('Shutting down...');
    clearInterval(cleanupInterval);
    searchIndexer.stopPeriodicSweep();
    wikiIndexer.stopPeriodicSweep();
    stopFragmentTtlSweep();
    stopSpawnReconcile();
    stopAgentReaper();
    if (syncInterval) {
      clearInterval(syncInterval);
    }
    if (spawnRootsRescanInterval) {
      clearInterval(spawnRootsRescanInterval);
    }
    outboxFlusher?.stop();
    sessionKeyHolder?.stop();
    registration?.stop();

    cleanupAllSpawns();
    await app.close();
    closeDatabase();
    process.exit(0);
  };

  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  installCoordinatorReloadSignalHandler();

  // Start server
  try {
    await app.listen({
      port: config.port,
      host: config.host,
    });
    logger.info(
      `Beacon listening on ${beaconProtocol}://${config.host}:${config.port}`
    );
  } catch (err) {
    logger.error(err);
    process.exit(1);
  }
}

if (
  process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  main();
}

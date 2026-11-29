import Database from 'better-sqlite3';
import path from 'path';
import fs from 'fs';
import { logger } from '../logger.js';

let db: Database.Database | null = null;

export function initDatabase(dataPath: string): Database.Database {
  logger.info(`Initializing database at: ${dataPath}`);
  fs.mkdirSync(path.dirname(dataPath), { recursive: true });
  db = new Database(dataPath);

  db.exec(`
    CREATE TABLE IF NOT EXISTS personas (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      systemPrompt TEXT NOT NULL,
      scope TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS skills (
      key TEXT PRIMARY KEY,
      id TEXT NOT NULL,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      trigger TEXT NOT NULL,
      body TEXT NOT NULL,
      scope TEXT NOT NULL,
      personaId TEXT,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS macros (
      id TEXT PRIMARY KEY,
      description TEXT NOT NULL,
      body TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'local',
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS beacons (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER,
      connectedAt INTEGER NOT NULL,
      lastHeartbeat INTEGER NOT NULL,
      spawn_roots TEXT,
      default_spawn_root TEXT
    );

    CREATE TABLE IF NOT EXISTS beacon_sessions (
      id TEXT PRIMARY KEY,
      beacon_id TEXT NOT NULL,
      agent_id TEXT NOT NULL,
      persona_id TEXT,
      connected_at INTEGER NOT NULL,
      disconnected_at INTEGER,
      duration_ms INTEGER,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      FOREIGN KEY (beacon_id) REFERENCES beacons(id)
    );

    CREATE INDEX IF NOT EXISTS idx_beacon_sessions_beacon ON beacon_sessions(beacon_id);
    CREATE INDEX IF NOT EXISTS idx_beacon_sessions_agent ON beacon_sessions(agent_id);
    CREATE TABLE IF NOT EXISTS beacon_trust (
      beacon_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      public_key TEXT NOT NULL,
      host TEXT NOT NULL,
      port INTEGER,
      status TEXT NOT NULL DEFAULT 'pending',
      approved_at INTEGER,
      tls_fingerprint TEXT,
      verification_code TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS knowledge (
      id TEXT PRIMARY KEY,
      type TEXT NOT NULL,
      key TEXT NOT NULL,
      value TEXT NOT NULL,
      source_beacon_id TEXT,
      source_agent_id TEXT,
      confidence REAL DEFAULT 1.0,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_knowledge_type ON knowledge(type);
    CREATE INDEX IF NOT EXISTS idx_knowledge_key ON knowledge(key);
    CREATE INDEX IF NOT EXISTS idx_knowledge_source ON knowledge(source_beacon_id);

    CREATE TABLE IF NOT EXISTS swarm_sessions (
      id TEXT PRIMARY KEY,
      persona_id TEXT,
      beacon_id TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      status TEXT NOT NULL DEFAULT 'active'
    );

    CREATE TABLE IF NOT EXISTS swarm_events (
      id TEXT PRIMARY KEY,
      sessionId TEXT NOT NULL,
      correlationId TEXT,
      type TEXT NOT NULL,
      payload TEXT,
      metadata TEXT,
      createdAt INTEGER NOT NULL,
      FOREIGN KEY (sessionId) REFERENCES swarm_sessions(id)
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS swarm_events_fts USING fts5(
      payload, content='swarm_events', content_rowid='id'
    );

    CREATE INDEX IF NOT EXISTS idx_swarm_events_session ON swarm_events(sessionId);
    CREATE INDEX IF NOT EXISTS idx_swarm_events_correlation ON swarm_events(correlationId);

    CREATE TABLE IF NOT EXISTS agent_locations (
      agent_id TEXT PRIMARY KEY,
      beacon_id TEXT NOT NULL,
      persona_id TEXT,
      connected_at INTEGER NOT NULL,
      last_heartbeat INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_agent_locations_beacon ON agent_locations(beacon_id);

    CREATE TABLE IF NOT EXISTS insights (
      id TEXT PRIMARY KEY,
      targetType TEXT NOT NULL,
      targetId TEXT NOT NULL,
      insight TEXT NOT NULL,
      timestamp TEXT NOT NULL,
      lastExamined TEXT,
      scope TEXT NOT NULL DEFAULT 'coordinator'
    );

    CREATE INDEX IF NOT EXISTS idx_insights_target ON insights(targetType, targetId);

    CREATE TABLE IF NOT EXISTS principles (
      id TEXT PRIMARY KEY,
      targetType TEXT NOT NULL,
      targetId TEXT NOT NULL,
      principle TEXT NOT NULL,
      source TEXT,
      createdAt TEXT NOT NULL,
      scope TEXT NOT NULL DEFAULT 'coordinator'
    );

    CREATE INDEX IF NOT EXISTS idx_principles_target ON principles(targetType, targetId);

    CREATE TABLE IF NOT EXISTS web_token (
      id INTEGER PRIMARY KEY,
      token TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS coordinator_config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,            -- JSON string
      secret INTEGER NOT NULL DEFAULT 0,
      description TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS coordinator_secrets (
      name TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tool_definitions (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NOT NULL,
      defaultHidden INTEGER NOT NULL DEFAULT 0,
      source TEXT NOT NULL,
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL
    );

    CREATE UNIQUE INDEX IF NOT EXISTS idx_tool_definitions_name ON tool_definitions(name);

    CREATE TABLE IF NOT EXISTS fragments (
      id TEXT NOT NULL,
      target TEXT NOT NULL,
      content TEXT NOT NULL,
      phase TEXT NOT NULL DEFAULT 'header',
      scope TEXT NOT NULL DEFAULT 'coordinator',
      createdAt INTEGER NOT NULL,
      updatedAt INTEGER NOT NULL,
      expiresAt INTEGER,
      PRIMARY KEY (id, target)
    );

    CREATE INDEX IF NOT EXISTS idx_fragments_target ON fragments(target);
    CREATE INDEX IF NOT EXISTS idx_fragments_expires ON fragments(expiresAt);

    CREATE TABLE IF NOT EXISTS wiki_page_metadata (
      page_id      TEXT PRIMARY KEY,
      read_count   INTEGER NOT NULL DEFAULT 0,
      last_read_at INTEGER NOT NULL
    );
  `);

  // Idempotent migration: add lastExamined to existing insights tables.
  const insightCols = db.prepare('PRAGMA table_info(insights)').all() as Array<{
    name: string;
  }>;
  if (!insightCols.some(c => c.name === 'lastExamined')) {
    db.exec('ALTER TABLE insights ADD COLUMN lastExamined TEXT');
  }

  // Idempotent migration: skills gained a synthetic `key` primary key and a
  // nullable `personaId` owner column. Rebuild legacy flat tables in place
  // (global rows keep key === id).
  const skillCols = db.prepare('PRAGMA table_info(skills)').all() as Array<{
    name: string;
  }>;
  if (skillCols.length > 0 && !skillCols.some(c => c.name === 'key')) {
    db.exec(`
      CREATE TABLE skills_new (
        key TEXT PRIMARY KEY,
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        trigger TEXT NOT NULL,
        body TEXT NOT NULL,
        scope TEXT NOT NULL,
        personaId TEXT,
        createdAt INTEGER NOT NULL,
        updatedAt INTEGER NOT NULL
      );
      INSERT INTO skills_new (key, id, name, description, trigger, body, scope, personaId, createdAt, updatedAt)
        SELECT id, id, name, description, trigger, body, scope, NULL, createdAt, updatedAt FROM skills;
      DROP TABLE skills;
      ALTER TABLE skills_new RENAME TO skills;
    `);
    logger.info('Migrated skills table to synthetic key + personaId owner');
  } else if (
    skillCols.length > 0 &&
    !skillCols.some(c => c.name === 'personaId')
  ) {
    db.exec('ALTER TABLE skills ADD COLUMN personaId TEXT');
  }

  // Idempotent migration for beacon_trust: add verification_code and drop
  // the obsolete approval_token column.
  const beaconTrustCols = db
    .prepare('PRAGMA table_info(beacon_trust)')
    .all() as Array<{ name: string }>;
  if (!beaconTrustCols.some(c => c.name === 'verification_code')) {
    db.exec('ALTER TABLE beacon_trust ADD COLUMN verification_code TEXT');
  }
  if (!beaconTrustCols.some(c => c.name === 'fingerprint_confirmed_at')) {
    db.exec(
      'ALTER TABLE beacon_trust ADD COLUMN fingerprint_confirmed_at INTEGER'
    );
  }
  if (beaconTrustCols.some(c => c.name === 'approval_token')) {
    db.exec('ALTER TABLE beacon_trust DROP COLUMN approval_token');
  }

  // Idempotent migration: add spawn_roots + default_spawn_root to beacons.
  const beaconCols = db.prepare('PRAGMA table_info(beacons)').all() as Array<{
    name: string;
  }>;
  if (!beaconCols.some(c => c.name === 'spawn_roots')) {
    db.exec('ALTER TABLE beacons ADD COLUMN spawn_roots TEXT');
  }
  if (!beaconCols.some(c => c.name === 'default_spawn_root')) {
    db.exec('ALTER TABLE beacons ADD COLUMN default_spawn_root TEXT');
  }

  makeBeaconPortOptional(db);

  migrateSwarmSessionColumns(db);

  // Extension capability cache + bundle registry.
  db.exec(`
    CREATE TABLE IF NOT EXISTS extension_capabilities (
      node_id TEXT PRIMARY KEY,
      manifest TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS extension_bundles (
      node_id TEXT NOT NULL,
      name TEXT NOT NULL,
      version TEXT NOT NULL,
      hash TEXT NOT NULL,
      path TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (node_id, name)
    );

    CREATE TABLE IF NOT EXISTS pre_approval_tokens (
      durable_id TEXT PRIMARY KEY,
      burn_public_key TEXT NOT NULL,
      label TEXT,
      issued_at INTEGER NOT NULL,
      expires_at INTEGER NOT NULL,
      burned_at INTEGER,
      burned_by TEXT
    );
  `);

  // Seed built-in tool definitions
  seedBuiltinToolDefinitions();

  logger.info('Database initialized successfully');
  return db;
}

/**
 * Rebuild `beacons` and `beacon_trust` so `port` is nullable. Extensions have
 * no listen port, so their rows store NULL (ADR 257). SQLite cannot drop a NOT
 * NULL constraint in place, so each table is copied into a replacement table
 * with explicit DDL.
 */
export function makeBeaconPortOptional(db: Database.Database): void {
  // DROP TABLE on a referenced parent fails while foreign_keys is ON, so the
  // rebuild runs with enforcement suspended. The pragma is a no-op inside a
  // transaction, so it must wrap the BEGIN/COMMIT blocks from the outside.
  const fkWasOn = db.pragma('foreign_keys', { simple: true }) === 1;
  db.pragma('foreign_keys = OFF');
  try {
    for (const table of ['beacons', 'beacon_trust'] as const) {
      const cols = db.prepare(`PRAGMA table_info(${table})`).all() as Array<{
        name: string;
        notnull: number;
      }>;
      const port = cols.find(c => c.name === 'port');
      if (!port || port.notnull === 0) continue;

      const names = cols.map(c => c.name).join(', ');
      const ddl =
        table === 'beacons'
          ? `CREATE TABLE beacons_new (
             id TEXT PRIMARY KEY,
             name TEXT NOT NULL,
             host TEXT NOT NULL,
             port INTEGER,
             connectedAt INTEGER NOT NULL,
             lastHeartbeat INTEGER NOT NULL,
             spawn_roots TEXT,
             default_spawn_root TEXT
           )`
          : `CREATE TABLE beacon_trust_new (
             beacon_id TEXT PRIMARY KEY,
             name TEXT NOT NULL,
             public_key TEXT NOT NULL,
             host TEXT NOT NULL,
             port INTEGER,
             status TEXT NOT NULL DEFAULT 'pending',
             approved_at INTEGER,
             tls_fingerprint TEXT,
             fingerprint_confirmed_at INTEGER,
             verification_code TEXT,
             created_at INTEGER NOT NULL,
             updated_at INTEGER NOT NULL
           )`;

      db.exec('BEGIN');
      try {
        db.exec(ddl);
        db.exec(
          `INSERT INTO ${table}_new (${names}) SELECT ${names} FROM ${table}`
        );
        db.exec(`DROP TABLE ${table}`);
        db.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`);
        db.exec('COMMIT');
        logger.info(`Migrated ${table}.port to nullable`);
      } catch (err) {
        db.exec('ROLLBACK');
        throw err;
      }
    }
  } finally {
    if (fkWasOn) db.pragma('foreign_keys = ON');
  }
}

/**
 * Add the `swarm_sessions` columns that earlier schemas lack. Backfill the
 * status-change stamp for rows that predate the column. Idempotent: each
 * column is probed before it is added, so the backfill runs one time only.
 */
export function migrateSwarmSessionColumns(db: Database.Database): void {
  const cols = db.prepare('PRAGMA table_info(swarm_sessions)').all() as Array<{
    name: string;
  }>;

  if (!cols.some(c => c.name === 'interactive')) {
    db.exec(
      'ALTER TABLE swarm_sessions ADD COLUMN interactive INTEGER NOT NULL DEFAULT 0'
    );
  }

  if (!cols.some(c => c.name === 'session_snapshot')) {
    db.exec('ALTER TABLE swarm_sessions ADD COLUMN session_snapshot TEXT');
  }

  // ended_at records the real stop time. NULL means the session is live, or
  // the row predates this column.
  if (!cols.some(c => c.name === 'ended_at')) {
    db.exec('ALTER TABLE swarm_sessions ADD COLUMN ended_at INTEGER');
  }

  // status_changed_at records when the status last changed. The backfill uses
  // updatedAt, which every status write also rewrites. It is the best proxy
  // for a row that predates this column.
  if (!cols.some(c => c.name === 'status_changed_at')) {
    db.exec('ALTER TABLE swarm_sessions ADD COLUMN status_changed_at INTEGER');
    db.exec(
      'UPDATE swarm_sessions SET status_changed_at = updatedAt WHERE status_changed_at IS NULL'
    );
  }
}

export function getDatabase(): Database.Database {
  if (!db) {
    throw new Error('Database not initialized. Call initDatabase() first.');
  }
  return db;
}

export function closeDatabase(): void {
  if (db) {
    db.close();
    db = null;
    logger.info('Database closed');
  }
}

// ── Built-in tool definition seeding ────────────────────────────────

const BUILTIN_HIDDEN_TOOLS: Array<{
  name: string;
  description: string;
}> = [
  {
    name: 'swarm__wiki_write',
    description: 'Create or update a wiki page in the swarm knowledge base',
  },
  {
    name: 'swarm__wiki_edit',
    description: 'Surgically edit an existing wiki page body and/or metadata',
  },
  {
    name: 'swarm__wiki_delete',
    description: 'Delete a wiki page from the swarm knowledge base',
  },
  {
    name: 'self-improvement__insights-list',
    description:
      'List all insight files with their entry counts and last timestamps',
  },
  {
    name: 'self-improvement__insights-recall',
    description: 'Read all insights for a specific target',
  },
  {
    name: 'self-improvement__principles-store',
    description: 'Store a principle',
  },
  {
    name: 'self-improvement__principles-delete',
    description: 'Delete a principle',
  },
];

/**
 * Seed built-in tool definitions that should be hidden by default.
 * Only inserts tools that don't already exist, so user customizations
 * and agent-pushed definitions are preserved.
 */
export function seedBuiltinToolDefinitions(): void {
  const existing = getToolDefinitions();
  const existingNames = new Set(existing.map(t => t.name));

  for (const tool of BUILTIN_HIDDEN_TOOLS) {
    if (!existingNames.has(tool.name)) {
      upsertToolDefinition(tool.name, tool.description, true, 'builtin');
      logger.info(`Seeded built-in hidden tool: ${tool.name}`);
    }
  }
}

// ── Tool Definition operations ──────────────────────────────────────

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  defaultHidden: number;
  source: string;
  createdAt: number;
  updatedAt: number;
}

export function upsertToolDefinition(
  name: string,
  description: string,
  defaultHidden: boolean,
  source: string
): ToolDefinition {
  const now = Date.now();
  const id = name;
  const stmt = getDatabase().prepare(`
    INSERT OR REPLACE INTO tool_definitions (id, name, description, defaultHidden, source, createdAt, updatedAt)
    VALUES (@id, @name, @description, @defaultHidden, @source, @createdAt, @updatedAt)
  `);
  stmt.run({
    id,
    name,
    description,
    defaultHidden: defaultHidden ? 1 : 0,
    source,
    createdAt: now,
    updatedAt: now,
  });
  return {
    id,
    name,
    description,
    defaultHidden: defaultHidden ? 1 : 0,
    source,
    createdAt: now,
    updatedAt: now,
  };
}

export function getToolDefinitions(): ToolDefinition[] {
  const stmt = getDatabase().prepare(
    'SELECT * FROM tool_definitions ORDER BY name'
  );
  return stmt.all() as ToolDefinition[];
}

export function getDefaultHiddenTools(): ToolDefinition[] {
  const stmt = getDatabase().prepare(
    'SELECT * FROM tool_definitions WHERE defaultHidden = 1 ORDER BY name'
  );
  return stmt.all() as ToolDefinition[];
}

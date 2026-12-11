import Database from 'better-sqlite3';
import path from 'node:path';
import fs from 'node:fs';
import { logger } from '../logger.js';

/**
 * Gateway SQLite database.
 *
 * A single .sqlite file (the adapter's `dataPath`) holds both the Matrix
 * sync store and the E2EE crypto store for that adapter. This mirrors how
 * drone-beacon / drone-coordinator persist their data via `better-sqlite3`,
 * and replaces the previous IndexedDBStore hack which silently fell back to
 * an in-memory store on a headless Node host (so everything was lost on
 * restart).
 *
 * All schema is created idempotently via CREATE TABLE IF NOT EXISTS.
 */

export type GatewayDatabase = Database.Database;

/**
 * Open (or create) the gateway database at `dataPath` and ensure the schema
 * exists. Parent directories are created as needed.
 */
export function openGatewayDb(dataPath: string): GatewayDatabase {
  logger.info({ dataPath }, 'Initializing gateway SQLite database');
  fs.mkdirSync(path.dirname(dataPath), { recursive: true });
  const db = new Database(dataPath);
  initGatewaySchema(db);
  logger.info({ dataPath }, 'Gateway SQLite database ready');
  return db;
}

/**
 * Create all tables used by the gateway's Matrix stores.
 *
 * Split into crypto-store tables and sync-store tables so either store
 * implementation can rely on its own schema existing.
 */
export function initGatewaySchema(db: GatewayDatabase): void {
  createCryptoSchema(db);
  createSyncSchema(db);
  createGatewayStateSchema(db);
  createScheduleSchema(db);
}

/**
 * Crypto-store tables (legacy libolm `CryptoStore` interface).
 * Mirrors the object stores the SDK expects; serialized as TEXT blobs.
 */
function createCryptoSchema(db: GatewayDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS crypto_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS crypto_account (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      pickle TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS cross_signing_keys (
      keys TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS secret_store_private_keys (
      type TEXT PRIMARY KEY,
      key TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS outgoing_room_key_requests (
      request_id TEXT PRIMARY KEY,
      request_txn_id TEXT,
      recipients TEXT NOT NULL,
      request_body TEXT NOT NULL,
      state INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS end_to_end_sessions (
      device_key TEXT NOT NULL,
      session_id TEXT NOT NULL,
      session TEXT NOT NULL,
      last_received_ts INTEGER,
      PRIMARY KEY (device_key, session_id)
    );

    CREATE TABLE IF NOT EXISTS inbound_group_sessions (
      sender_key TEXT NOT NULL,
      session_id TEXT NOT NULL,
      session_data TEXT NOT NULL,
      needs_backup INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (sender_key, session_id)
    );

    CREATE TABLE IF NOT EXISTS device_data (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      device_data TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS e2e_rooms (
      room_id TEXT PRIMARY KEY,
      room_info TEXT NOT NULL
    );
  `);
}

/**
 * Sync-store tables.
 *
 * The sync store (like matrix-js-sdk's IndexedDBStore) keeps the live
 * Room/User objects in memory and only persists the *accumulated* sync state
 * (the merged result of every /sync response, not the last delta), presence
 * events, out-of-band membership, pending events, to-device batches, client
 * options, and the sync token. On startup the client replays the accumulated
 * state to rebuild in-memory state.
 */
function createSyncSchema(db: GatewayDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sync_meta (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS saved_sync (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      sync_token TEXT NOT NULL,
      data TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS presence_events (
      user_id TEXT PRIMARY KEY,
      event TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS oob_members (
      room_id TEXT PRIMARY KEY,
      events TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS pending_events (
      room_id TEXT PRIMARY KEY,
      events TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS to_device_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      event_type TEXT NOT NULL,
      txn_id TEXT NOT NULL,
      batch TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS client_options (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      options TEXT NOT NULL
    );
  `);
}

/**
 * Gateway-state tables: portable-context snapshots (one row per conversation,
 * latest-wins) and the pending outbound ledger (messages the gateway itself
 * posted, awaiting delivery in the agent's next turn).
 *
 * The snapshot `context` is stored already disclosure-free (the capability
 * strips the continuation reminder on export); the gateway never rewrites it.
 */
function createGatewayStateSchema(db: GatewayDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS context_snapshots (
      adapter_id      TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      context         TEXT NOT NULL,
      updated_at      INTEGER NOT NULL,
      PRIMARY KEY (adapter_id, conversation_id)
    );

    CREATE TABLE IF NOT EXISTS pending_outbound (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      adapter_id      TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      platform_ref    TEXT,
      text            TEXT NOT NULL,
      created_at      INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_pending_outbound_conversation
      ON pending_outbound (adapter_id, conversation_id, id);
  `);
}

/**
 * Schedule tables: pending one-time wake-ups an agent set for itself in a
 * conversation. Durable so an overdue wake-up survives a gateway restart.
 */
function createScheduleSchema(db: GatewayDatabase): void {
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduled_wakeups (
      id              TEXT PRIMARY KEY,
      adapter_id      TEXT NOT NULL,
      conversation_id TEXT NOT NULL,
      note            TEXT NOT NULL,
      due_at          INTEGER NOT NULL,
      created_at      INTEGER NOT NULL,
      attempts        INTEGER NOT NULL DEFAULT 0
    );

    CREATE INDEX IF NOT EXISTS idx_scheduled_wakeups_due
      ON scheduled_wakeups (adapter_id, conversation_id, due_at);
  `);
}

/** True when `table` is absent, or already carries an `adapter_id` column. */
function hasAdapterColumn(db: GatewayDatabase, table: string): boolean {
  const cols = db.pragma(`table_info(${table})`) as Array<{ name: string }>;
  return cols.length === 0 || cols.some(c => c.name === 'adapter_id');
}

/**
 * Rebuild one gateway-state table with an `adapter_id` column and backfill it.
 * SQLite cannot change a primary key in place, so create a new table, copy the
 * rows (stamped with `adapterId`), drop the old table and rename. The new DDL
 * must list every column. The adapter id is bound, never interpolated.
 */
function rebuildWithAdapterKey(
  db: GatewayDatabase,
  adapterId: string,
  table: string,
  newTableDdl: string,
  oldColumns: string[]
): void {
  if (hasAdapterColumn(db, table)) return;
  db.exec(newTableDdl);
  const rows = db
    .prepare(`SELECT ${oldColumns.join(', ')} FROM ${table}`)
    .all() as Array<Record<string, unknown>>;
  const placeholders = ['adapter_id', ...oldColumns].map(() => '?').join(', ');
  const insert = db.prepare(
    `INSERT INTO ${table}_new (adapter_id, ${oldColumns.join(', ')}) ` +
      `VALUES (${placeholders})`
  );
  for (const row of rows) {
    insert.run(adapterId, ...oldColumns.map(column => row[column]));
  }
  db.exec(`DROP TABLE ${table}`);
  db.exec(`ALTER TABLE ${table}_new RENAME TO ${table}`);
}

/**
 * Move the gateway state tables to a composite (adapter_id, conversation_id)
 * key. Runs once per database: a fresh database already has the new shape, so
 * every guard short-circuits. Every existing row belongs to the owning adapter,
 * so the backfill stamps `adapterId` onto it.
 */
export function migrateGatewayStateToAdapterKey(
  db: GatewayDatabase,
  adapterId: string
): void {
  db.transaction(() => {
    rebuildWithAdapterKey(
      db,
      adapterId,
      'context_snapshots',
      `CREATE TABLE context_snapshots_new (
        adapter_id      TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        context         TEXT NOT NULL,
        updated_at      INTEGER NOT NULL,
        PRIMARY KEY (adapter_id, conversation_id)
      );`,
      ['conversation_id', 'context', 'updated_at']
    );
    rebuildWithAdapterKey(
      db,
      adapterId,
      'pending_outbound',
      `CREATE TABLE pending_outbound_new (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        adapter_id      TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        platform_ref    TEXT,
        text            TEXT NOT NULL,
        created_at      INTEGER NOT NULL
      );`,
      ['id', 'conversation_id', 'platform_ref', 'text', 'created_at']
    );
    rebuildWithAdapterKey(
      db,
      adapterId,
      'scheduled_wakeups',
      `CREATE TABLE scheduled_wakeups_new (
        id              TEXT PRIMARY KEY,
        adapter_id      TEXT NOT NULL,
        conversation_id TEXT NOT NULL,
        note            TEXT NOT NULL,
        due_at          INTEGER NOT NULL,
        created_at      INTEGER NOT NULL,
        attempts        INTEGER NOT NULL DEFAULT 0
      );`,
      ['id', 'conversation_id', 'note', 'due_at', 'created_at', 'attempts']
    );
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_pending_outbound_conversation
         ON pending_outbound (adapter_id, conversation_id, id)`
    );
    db.exec(
      `CREATE INDEX IF NOT EXISTS idx_scheduled_wakeups_due
         ON scheduled_wakeups (adapter_id, conversation_id, due_at)`
    );
  })();
}

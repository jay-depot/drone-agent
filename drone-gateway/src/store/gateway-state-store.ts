import type { DronePortableContextExport } from 'drone-core';
import type { GatewayDatabase } from './db.js';

/**
 * One row per conversation holding the latest exported portable context.
 * `better-sqlite3` is synchronous by design, so these methods are sync — this
 * mirrors the beacon/coordinator DB layers.
 */
export interface ContextSnapshotStore {
  saveSnapshot(
    conversationId: string,
    context: DronePortableContextExport
  ): void;
  getSnapshot(conversationId: string): DronePortableContextExport | null;
  deleteSnapshot(conversationId: string): void;
}

export interface OutboundLedgerEntry {
  id: number;
  platformRef?: string;
  text: string;
  createdAt: number;
}

export interface OutboundLedgerHandle {
  append(
    conversationId: string,
    entry: { platformRef?: string; text: string }
  ): void;
  list(conversationId: string): OutboundLedgerEntry[];
  remove(ids: number[]): void;
}

/**
 * Portable-context snapshot store. The stored `context` is always the value
 * returned by the capability's `exportContext`, which has already stripped the
 * continuation-disclosure reminder (see D5) — the gateway never rewrites it.
 */
export function createContextSnapshotStore(
  db: GatewayDatabase,
  adapterId: string
): ContextSnapshotStore {
  const upsert = db.prepare(
    `INSERT OR REPLACE INTO context_snapshots
       (adapter_id, conversation_id, context, updated_at)
     VALUES (?, ?, ?, ?)`
  );
  const select = db.prepare(
    `SELECT context FROM context_snapshots
     WHERE adapter_id = ? AND conversation_id = ?`
  );
  const del = db.prepare(
    `DELETE FROM context_snapshots
     WHERE adapter_id = ? AND conversation_id = ?`
  );

  return {
    saveSnapshot(conversationId, context) {
      upsert.run(
        adapterId,
        conversationId,
        JSON.stringify(context),
        Date.now()
      );
    },
    getSnapshot(conversationId) {
      const row = select.get(adapterId, conversationId) as
        { context: string } | undefined;
      if (!row) return null;
      return JSON.parse(row.context) as DronePortableContextExport;
    },
    deleteSnapshot(conversationId) {
      del.run(adapterId, conversationId);
    },
  };
}

/**
 * Outbound ledger: messages the gateway posted on the agent's behalf (via the
 * injection API), persisted so they survive a restart. Rows are deleted only
 * after a turn drains them successfully.
 */
export function createOutboundLedger(
  db: GatewayDatabase,
  adapterId: string
): OutboundLedgerHandle {
  const insert = db.prepare(
    `INSERT INTO pending_outbound
       (adapter_id, conversation_id, platform_ref, text, created_at)
     VALUES (?, ?, ?, ?, ?)`
  );
  const select = db.prepare(
    `SELECT id, platform_ref, text, created_at
     FROM pending_outbound
     WHERE adapter_id = ? AND conversation_id = ?
     ORDER BY id`
  );

  return {
    append(conversationId, entry) {
      insert.run(
        adapterId,
        conversationId,
        entry.platformRef ?? null,
        entry.text,
        Date.now()
      );
    },
    list(conversationId) {
      const rows = select.all(adapterId, conversationId) as Array<{
        id: number;
        platform_ref: string | null;
        text: string;
        created_at: number;
      }>;
      return rows.map(row => ({
        id: row.id,
        platformRef: row.platform_ref ?? undefined,
        text: row.text,
        createdAt: row.created_at,
      }));
    },
    remove(ids) {
      if (ids.length === 0) return;
      const placeholders = ids.map(() => '?').join(',');
      db.prepare(
        `DELETE FROM pending_outbound WHERE id IN (${placeholders})`
      ).run(...ids);
    },
  };
}

/**
 * A pending one-time wake-up an agent scheduled for itself in a conversation.
 * `attempts` counts failed wake turns (a thrown `send`), never successful ones.
 */
export interface ScheduledWakeup {
  id: string;
  conversationId: string;
  note: string;
  dueAt: number;
  createdAt: number;
  attempts: number;
}

/**
 * Durable store for pending wake-ups. Synchronous, matching the other stores.
 * `list` and `due` order rows by `due_at` ascending, then by `created_at`.
 */
export interface ScheduledWakeupStore {
  insert(input: {
    id: string;
    conversationId: string;
    note: string;
    dueAt: number;
  }): void;
  list(conversationId: string): ScheduledWakeup[];
  get(id: string): ScheduledWakeup | null;
  due(conversationId: string, now: number): ScheduledWakeup[];
  /**
   * Take the in-flight claim on a row. Return true when this caller takes the
   * claim, and false when another caller already holds it. Use this to stop two
   * wake ticks from firing the same row.
   */
  claim(id: string): boolean;
  /** Release a claim taken by claim(). Safe when no claim is held. */
  release(id: string): void;
  remove(id: string): void;
  bumpAttempts(id: string): number;
}

type ScheduledWakeupRow = {
  id: string;
  conversation_id: string;
  note: string;
  due_at: number;
  created_at: number;
  attempts: number;
};

function mapWakeupRow(row: ScheduledWakeupRow): ScheduledWakeup {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    note: row.note,
    dueAt: row.due_at,
    createdAt: row.created_at,
    attempts: row.attempts,
  };
}

export function createScheduledWakeupStore(
  db: GatewayDatabase,
  adapterId: string
): ScheduledWakeupStore {
  const insert = db.prepare(
    `INSERT INTO scheduled_wakeups
       (id, adapter_id, conversation_id, note, due_at, created_at, attempts)
     VALUES (?, ?, ?, ?, ?, ?, 0)`
  );
  const selectOne = db.prepare(
    `SELECT id, conversation_id, note, due_at, created_at, attempts
     FROM scheduled_wakeups WHERE id = ?`
  );
  const selectByConversation = db.prepare(
    `SELECT id, conversation_id, note, due_at, created_at, attempts
     FROM scheduled_wakeups
     WHERE adapter_id = ? AND conversation_id = ?
     ORDER BY due_at ASC, created_at ASC`
  );
  const selectDue = db.prepare(
    `SELECT id, conversation_id, note, due_at, created_at, attempts
     FROM scheduled_wakeups
     WHERE adapter_id = ? AND conversation_id = ? AND due_at <= ?
     ORDER BY due_at ASC, created_at ASC`
  );
  const del = db.prepare(`DELETE FROM scheduled_wakeups WHERE id = ?`);
  const bump = db.prepare(
    `UPDATE scheduled_wakeups SET attempts = attempts + 1 WHERE id = ?`
  );
  const readAttempts = db.prepare(
    `SELECT attempts FROM scheduled_wakeups WHERE id = ?`
  );

  const claimed = new Set<string>();

  return {
    insert(input) {
      insert.run(
        input.id,
        adapterId,
        input.conversationId,
        input.note,
        input.dueAt,
        Date.now()
      );
    },
    list(conversationId) {
      const rows = selectByConversation.all(
        adapterId,
        conversationId
      ) as ScheduledWakeupRow[];
      return rows.map(mapWakeupRow);
    },
    get(id) {
      const row = selectOne.get(id) as ScheduledWakeupRow | undefined;
      return row ? mapWakeupRow(row) : null;
    },
    due(conversationId, now) {
      const rows = selectDue.all(
        adapterId,
        conversationId,
        now
      ) as ScheduledWakeupRow[];
      return rows.map(mapWakeupRow);
    },
    remove(id) {
      del.run(id);
      claimed.delete(id);
    },
    claim(id) {
      if (claimed.has(id)) return false;
      claimed.add(id);
      return true;
    },
    release(id) {
      claimed.delete(id);
    },
    bumpAttempts(id) {
      bump.run(id);
      const row = readAttempts.get(id) as { attempts: number } | undefined;
      return row?.attempts ?? 0;
    },
  };
}

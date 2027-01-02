import { describe, expect, it, beforeEach, afterEach } from 'vitest';
import Database from 'better-sqlite3';
import {
  initGatewaySchema,
  migrateGatewayStateToAdapterKey,
} from '../src/store/db.js';
import {
  createContextSnapshotStore,
  createOutboundLedger,
} from '../src/store/gateway-state-store.js';
import type { DronePortableContextExport } from 'drone-core';

const ADAPTER = 'matrix-1';

function makeExport(marker: string): DronePortableContextExport {
  return {
    version: 1,
    createdAt: '2026-10-12T00:00:00.000Z',
    session: {
      sourceSessionId: `session-${marker}`,
      turns: [
        {
          messages: [{ role: 'user', content: marker }],
        },
      ],
    },
    tools: [],
    pluginData: {},
  };
}

describe('gateway-state-store', () => {
  let db: Database.Database;

  beforeEach(() => {
    db = new Database(':memory:');
    initGatewaySchema(db);
  });

  afterEach(() => {
    db.close();
  });

  describe('ContextSnapshotStore', () => {
    it('round-trips a snapshot', () => {
      const store = createContextSnapshotStore(db, ADAPTER);
      const context = makeExport('a');
      store.saveSnapshot('conv-1', context);
      expect(store.getSnapshot('conv-1')).toEqual(context);
    });

    it('overwrites with latest-wins', () => {
      const store = createContextSnapshotStore(db, ADAPTER);
      store.saveSnapshot('conv-1', makeExport('a'));
      store.saveSnapshot('conv-1', makeExport('b'));
      expect(store.getSnapshot('conv-1')?.session.sourceSessionId).toBe(
        'session-b'
      );
      // One row per (adapter, conversation).
      const count = db
        .prepare('SELECT COUNT(*) AS n FROM context_snapshots')
        .get() as { n: number };
      expect(count.n).toBe(1);
    });

    it('returns null for an unknown conversation', () => {
      const store = createContextSnapshotStore(db, ADAPTER);
      expect(store.getSnapshot('missing')).toBeNull();
    });

    it('deletes a snapshot', () => {
      const store = createContextSnapshotStore(db, ADAPTER);
      store.saveSnapshot('conv-1', makeExport('a'));
      store.deleteSnapshot('conv-1');
      expect(store.getSnapshot('conv-1')).toBeNull();
    });

    it('isolates snapshots between adapters that share a conversation', () => {
      const storeA = createContextSnapshotStore(db, 'matrix-1');
      const storeB = createContextSnapshotStore(db, 'matrix-2');
      storeA.saveSnapshot('conv-1', makeExport('a'));
      storeB.saveSnapshot('conv-1', makeExport('b'));
      expect(storeA.getSnapshot('conv-1')?.session.sourceSessionId).toBe(
        'session-a'
      );
      expect(storeB.getSnapshot('conv-1')?.session.sourceSessionId).toBe(
        'session-b'
      );
      const count = db
        .prepare('SELECT COUNT(*) AS n FROM context_snapshots')
        .get() as { n: number };
      expect(count.n).toBe(2);
    });
  });

  describe('OutboundLedgerHandle', () => {
    it('lists entries in insertion order', () => {
      const ledger = createOutboundLedger(db, ADAPTER);
      ledger.append('conv-1', { platformRef: '$evt1', text: 'first' });
      ledger.append('conv-1', { text: 'second' });
      const entries = ledger.list('conv-1');
      expect(entries.map(e => e.text)).toEqual(['first', 'second']);
      expect(entries[0].platformRef).toBe('$evt1');
      expect(entries[1].platformRef).toBeUndefined();
    });

    it('scopes rows to their conversation', () => {
      const ledger = createOutboundLedger(db, ADAPTER);
      ledger.append('conv-1', { text: 'a' });
      ledger.append('conv-2', { text: 'b' });
      expect(ledger.list('conv-1').map(e => e.text)).toEqual(['a']);
      expect(ledger.list('conv-2').map(e => e.text)).toEqual(['b']);
    });

    it('isolates ledgers between adapters that share a conversation', () => {
      const ledgerA = createOutboundLedger(db, 'matrix-1');
      const ledgerB = createOutboundLedger(db, 'matrix-2');
      ledgerA.append('conv-1', { text: 'a' });
      ledgerB.append('conv-1', { text: 'b' });
      expect(ledgerA.list('conv-1').map(e => e.text)).toEqual(['a']);
      expect(ledgerB.list('conv-1').map(e => e.text)).toEqual(['b']);
    });

    it('removes the given ids only', () => {
      const ledger = createOutboundLedger(db, ADAPTER);
      ledger.append('conv-1', { text: 'a' });
      ledger.append('conv-1', { text: 'b' });
      const [firstEntry] = ledger.list('conv-1');
      ledger.remove([firstEntry.id]);
      expect(ledger.list('conv-1').map(e => e.text)).toEqual(['b']);
    });

    it('is a no-op for an empty id list', () => {
      const ledger = createOutboundLedger(db, ADAPTER);
      ledger.append('conv-1', { text: 'a' });
      ledger.remove([]);
      expect(ledger.list('conv-1')).toHaveLength(1);
    });

    it('is a no-op for a non-existent id', () => {
      const ledger = createOutboundLedger(db, ADAPTER);
      ledger.append('conv-1', { text: 'a' });
      ledger.remove([9999]);
      expect(ledger.list('conv-1')).toHaveLength(1);
    });
  });
});

describe('migrateGatewayStateToAdapterKey', () => {
  let db: Database.Database;

  /** Build a database in the pre-adapter_key shape, with rows in each table. */
  function makeLegacyDb(): Database.Database {
    const legacy = new Database(':memory:');
    legacy.exec(`
      CREATE TABLE context_snapshots (
        conversation_id TEXT PRIMARY KEY,
        context         TEXT NOT NULL,
        updated_at      INTEGER NOT NULL
      );
      CREATE TABLE pending_outbound (
        id              INTEGER PRIMARY KEY AUTOINCREMENT,
        conversation_id TEXT NOT NULL,
        platform_ref    TEXT,
        text            TEXT NOT NULL,
        created_at      INTEGER NOT NULL
      );
      CREATE TABLE scheduled_wakeups (
        id              TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL,
        note            TEXT NOT NULL,
        due_at          INTEGER NOT NULL,
        created_at      INTEGER NOT NULL,
        attempts        INTEGER NOT NULL DEFAULT 0
      );
    `);
    legacy
      .prepare(
        `INSERT INTO context_snapshots (conversation_id, context, updated_at)
         VALUES (?, ?, ?)`
      )
      .run('conv-1', JSON.stringify(makeExport('a')), 1);
    legacy
      .prepare(
        `INSERT INTO pending_outbound (conversation_id, platform_ref, text, created_at)
         VALUES (?, ?, ?, ?)`
      )
      .run('conv-1', '$evt1', 'hello', 2);
    legacy
      .prepare(
        `INSERT INTO scheduled_wakeups (id, conversation_id, note, due_at, created_at, attempts)
         VALUES (?, ?, ?, ?, ?, ?)`
      )
      .run('w1', 'conv-1', 'soup', 3, 4, 0);
    return legacy;
  }

  function columns(table: string): string[] {
    return (db.pragma(`table_info(${table})`) as Array<{ name: string }>).map(
      c => c.name
    );
  }

  beforeEach(() => {
    db = makeLegacyDb();
  });

  afterEach(() => {
    db.close();
  });

  it('backfills adapter_id onto every pre-existing row', () => {
    migrateGatewayStateToAdapterKey(db, 'matrix-1');

    const snapshot = db
      .prepare(
        'SELECT adapter_id, conversation_id, context FROM context_snapshots'
      )
      .get() as { adapter_id: string; conversation_id: string };
    expect(snapshot.adapter_id).toBe('matrix-1');
    expect(snapshot.conversation_id).toBe('conv-1');

    const outbound = db
      .prepare('SELECT adapter_id, text FROM pending_outbound')
      .get() as { adapter_id: string; text: string };
    expect(outbound.adapter_id).toBe('matrix-1');
    expect(outbound.text).toBe('hello');

    const wakeup = db
      .prepare('SELECT adapter_id, note, attempts FROM scheduled_wakeups')
      .get() as { adapter_id: string; note: string; attempts: number };
    expect(wakeup.adapter_id).toBe('matrix-1');
    expect(wakeup.note).toBe('soup');
    expect(wakeup.attempts).toBe(0);
  });

  it('gives context_snapshots a composite primary key', () => {
    migrateGatewayStateToAdapterKey(db, 'matrix-1');
    expect(columns('context_snapshots')).toContain('adapter_id');
    expect(() =>
      db
        .prepare(
          `INSERT INTO context_snapshots (adapter_id, conversation_id, context, updated_at)
           VALUES (?, ?, ?, ?)`
        )
        .run('matrix-2', 'conv-1', JSON.stringify(makeExport('b')), 5)
    ).not.toThrow();
  });

  it('is idempotent on a second run', () => {
    migrateGatewayStateToAdapterKey(db, 'matrix-1');
    expect(() => migrateGatewayStateToAdapterKey(db, 'matrix-1')).not.toThrow();
    const count = db
      .prepare('SELECT COUNT(*) AS n FROM context_snapshots')
      .get() as { n: number };
    expect(count.n).toBe(1);
    const wakeup = db
      .prepare('SELECT adapter_id FROM scheduled_wakeups')
      .get() as { adapter_id: string };
    expect(wakeup.adapter_id).toBe('matrix-1');
  });

  it('is a no-op on a fresh database that already has the new shape', () => {
    const fresh = new Database(':memory:');
    initGatewaySchema(fresh);
    const before = (
      fresh.pragma('table_info(context_snapshots)') as Array<{
        name: string;
      }>
    ).length;
    migrateGatewayStateToAdapterKey(fresh, 'matrix-1');
    const after = (
      fresh.pragma('table_info(context_snapshots)') as Array<{
        name: string;
      }>
    ).length;
    expect(after).toBe(before);
    fresh.close();
  });
});

import { getDatabase } from './init.js';
import { logger } from '../logger.js';
import type { DroneSessionSnapshot } from 'drone-core';
import { STREAM_DELTA_KINDS } from 'drone-core';

const LIVE_STATUSES = new Set(['active', 'stale']);
/** A non-live TARGET status stops the clock; the caller checks the from-status. */
function freezesClock(status: string): boolean {
  return !LIVE_STATUSES.has(status);
}

/** The stamp moves only when the status value changes. */
function nextStatusChangedAt(
  previousStatus: string,
  nextStatus: string,
  previousStamp: number | null,
  now: number
): number | null {
  return previousStatus !== nextStatus ? now : previousStamp;
}

export interface SwarmSession {
  id: string;
  personaId: string | null;
  beaconId: string;
  createdAt: number;
  updatedAt: number;
  endedAt: number | null;
  statusChangedAt: number | null;
  status: string;
  interactive: boolean;
  sessionSnapshot: DroneSessionSnapshot | null;
}

export interface SwarmEvent {
  id: string;
  sessionId: string;
  correlationId: string | null;
  type: string;
  payload: string | null;
  metadata: string | null;
  createdAt: number;
}

interface SwarmSessionRow {
  id: string;
  persona_id: string | null;
  beacon_id: string;
  createdAt: number;
  updatedAt: number;
  ended_at: number | null;
  status_changed_at: number | null;
  status: string;
  interactive: number;
  session_snapshot: string | null;
}

function rowToSwarmSession(row: SwarmSessionRow): SwarmSession {
  return {
    id: row.id,
    personaId: row.persona_id,
    beaconId: row.beacon_id,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    endedAt: row.ended_at,
    statusChangedAt: row.status_changed_at,
    status: row.status,
    interactive: row.interactive === 1,
    sessionSnapshot: row.session_snapshot
      ? (JSON.parse(row.session_snapshot) as DroneSessionSnapshot)
      : null,
  };
}
export function createSwarmSession(
  id: string,
  personaId: string | null,
  beaconId: string,
  interactive = false,
  sessionSnapshot: DroneSessionSnapshot | null = null
): SwarmSession {
  const now = Date.now();
  const stmt = getDatabase().prepare(`
    INSERT INTO swarm_sessions (id, persona_id, beacon_id, createdAt, updatedAt, status, interactive, session_snapshot, ended_at, status_changed_at)
    VALUES (@id, @personaId, @beaconId, @createdAt, @updatedAt, @status, @interactive, @sessionSnapshot, @endedAt, @statusChangedAt)
    ON CONFLICT(id) DO NOTHING
  `);
  const result = stmt.run({
    id,
    personaId,
    beaconId,
    createdAt: now,
    updatedAt: now,
    status: 'active',
    interactive: interactive ? 1 : 0,
    sessionSnapshot: sessionSnapshot ? JSON.stringify(sessionSnapshot) : null,
    endedAt: null,
    statusChangedAt: now,
  });

  if (result.changes === 0) {
    logger.info(`Swarm session already exists: ${id}; returning existing`);
    return getSwarmSession(id)!;
  }

  const session: SwarmSession = {
    id,
    personaId,
    beaconId,
    createdAt: now,
    updatedAt: now,
    status: 'active',
    endedAt: null,
    statusChangedAt: now,
    interactive,
    sessionSnapshot,
  };

  logger.info(`Created swarm session: ${session.id}`);
  return session;
}

export function getSwarmSession(id: string): SwarmSession | undefined {
  const stmt = getDatabase().prepare(
    'SELECT * FROM swarm_sessions WHERE id = ?'
  );
  const row = stmt.get(id) as SwarmSessionRow | undefined;
  return row ? rowToSwarmSession(row) : undefined;
}

export function listSwarmSessions(options?: {
  status?: string;
  exclude?: string;
  sortBy?: string;
  sortDirection?: string;
  limit?: number;
  offset?: number;
}): SwarmSession[] {
  let query = 'SELECT * FROM swarm_sessions WHERE 1=1';
  const params: unknown[] = [];

  if (options?.status) {
    query += ' AND status = ?';
    params.push(options.status);
  }

  if (options?.exclude) {
    query += ' AND status != ?';
    params.push(options.exclude);
  }

  const sortCol = options?.sortBy === 'updatedAt' ? 'updatedAt' : 'createdAt';
  const sortDir = options?.sortDirection === 'ASC' ? 'ASC' : 'DESC';
  query += ` ORDER BY ${sortCol} ${sortDir}`;

  if (options?.limit !== undefined) {
    query += ' LIMIT ?';
    params.push(options.limit);
  }
  if (options?.offset) {
    query += ' OFFSET ?';
    params.push(options.offset);
  }

  const stmt = getDatabase().prepare(query);
  const rows = stmt.all(...params) as SwarmSessionRow[];
  return rows.map(rowToSwarmSession);
}
export function markStaleSessions(thresholdMs: number): SwarmSession[] {
  const staleSessions = getStaleSessions(thresholdMs);
  const updated: SwarmSession[] = [];
  for (const session of staleSessions) {
    const now = Date.now();
    const statusChangedAt = nextStatusChangedAt(
      session.status,
      'stale',
      session.statusChangedAt,
      now
    );
    const stmt = getDatabase().prepare(
      'UPDATE swarm_sessions SET status = @status, updatedAt = @updatedAt, ended_at = @endedAt, status_changed_at = @statusChangedAt WHERE id = @id'
    );
    stmt.run({
      id: session.id,
      status: 'stale',
      updatedAt: now,
      endedAt: session.endedAt,
      statusChangedAt,
    });
    updated.push({
      ...session,
      status: 'stale',
      updatedAt: now,
      statusChangedAt,
    });
  }
  if (updated.length > 0) {
    logger.info(`Marked ${updated.length} stale session(s) as 'stale'`);
  }
  return updated;
}

/**
 * Move sessions stranded in `processing` to `ended`.
 *
 * A processing row is stranded when the ingest hook dies before it marks the
 * session. `ended` returns the session to the catch-up queue, so a failed
 * ingest is retried. The threshold must be well above the hook timeout
 * (300000 ms).
 */
export function markStrandedProcessingSessions(
  thresholdMs: number
): SwarmSession[] {
  const cutoff = Date.now() - thresholdMs;
  const rows = getDatabase()
    .prepare(
      `SELECT * FROM swarm_sessions
       WHERE status = 'processing'
         AND COALESCE(status_changed_at, updatedAt) < ?`
    )
    .all(cutoff) as SwarmSessionRow[];

  const updated: SwarmSession[] = [];
  for (const row of rows) {
    const result = transitionSessionStatus(row.id, 'processing', 'ended');
    if (!('error' in result)) {
      updated.push(result);
    }
  }
  if (updated.length > 0) {
    logger.info(
      `Cleared ${updated.length} stranded processing session(s) to 'ended'`
    );
  }
  return updated;
}

export function countSwarmSessions(options?: {
  status?: string;
  exclude?: string;
}): number {
  let query = 'SELECT COUNT(*) as count FROM swarm_sessions WHERE 1=1';
  const params: unknown[] = [];

  if (options?.status) {
    query += ' AND status = ?';
    params.push(options.status);
  }

  if (options?.exclude) {
    query += ' AND status != ?';
    params.push(options.exclude);
  }

  const stmt = getDatabase().prepare(query);
  const row = stmt.get(...params) as { count: number };
  return row.count;
}

export function updateSwarmSessionStatus(
  id: string,
  status: string
): SwarmSession | undefined {
  const existing = getSwarmSession(id);
  if (!existing) return undefined;

  const now = Date.now();
  const endedAt =
    LIVE_STATUSES.has(existing.status) && freezesClock(status)
      ? now
      : existing.endedAt;
  const statusChangedAt = nextStatusChangedAt(
    existing.status,
    status,
    existing.statusChangedAt,
    now
  );
  const stmt = getDatabase().prepare(`
    UPDATE swarm_sessions
    SET status = @status, updatedAt = @updatedAt, ended_at = @endedAt,
        status_changed_at = @statusChangedAt
    WHERE id = @id
  `);
  stmt.run({ id, status, updatedAt: now, endedAt, statusChangedAt });

  return { ...existing, status, updatedAt: now, endedAt, statusChangedAt };
}

export function transitionSessionStatus(
  id: string,
  fromStatus: string | string[],
  toStatus: string
): SwarmSession | { error: string } {
  const session = getSwarmSession(id);
  if (!session) return { error: 'Session not found' };

  const allowedFrom = Array.isArray(fromStatus) ? fromStatus : [fromStatus];
  if (!allowedFrom.includes(session.status)) {
    return {
      error: `Cannot transition from '${session.status}' to '${toStatus}'`,
    };
  }

  const now = Date.now();
  const endedAt =
    LIVE_STATUSES.has(session.status) && freezesClock(toStatus)
      ? now
      : session.endedAt;
  const statusChangedAt = nextStatusChangedAt(
    session.status,
    toStatus,
    session.statusChangedAt,
    now
  );
  const stmt = getDatabase().prepare(
    'UPDATE swarm_sessions SET status = @status, updatedAt = @updatedAt, ended_at = @endedAt, status_changed_at = @statusChangedAt WHERE id = @id'
  );
  stmt.run({ id, status: toStatus, updatedAt: now, endedAt, statusChangedAt });

  return {
    ...session,
    status: toStatus,
    updatedAt: now,
    endedAt,
    statusChangedAt,
  };
}

export function archiveSwarmSession(
  id: string
): SwarmSession | { error: string } {
  return transitionSessionStatus(id, 'processed', 'archived');
}

export function restoreSwarmSession(
  id: string
): SwarmSession | { error: string } {
  return transitionSessionStatus(id, 'archived', 'processed');
}

export function updateSwarmSessionPersona(
  id: string,
  personaId: string | null
): SwarmSession | undefined {
  const existing = getSwarmSession(id);
  if (!existing) return undefined;

  const now = Date.now();
  const stmt = getDatabase().prepare(`
    UPDATE swarm_sessions SET persona_id = @personaId, updatedAt = @updatedAt, ended_at = @endedAt, status_changed_at = @statusChangedAt WHERE id = @id
  `);
  stmt.run({
    id,
    personaId,
    updatedAt: now,
    endedAt: existing.endedAt,
    statusChangedAt: existing.statusChangedAt,
  });

  return { ...existing, personaId, updatedAt: now };
}

export function getStaleSessions(thresholdMs: number): SwarmSession[] {
  const cutoff = Date.now() - thresholdMs;
  const stmt = getDatabase().prepare(
    "SELECT * FROM swarm_sessions WHERE status = 'active' AND updatedAt < ?"
  );
  const rows = stmt.all(cutoff) as SwarmSessionRow[];
  return rows.map(rowToSwarmSession);
}

/**
 * Snapshots of all currently-active sessions, for replaying `sessionStarted`
 * to a node that just connected. Rows without a stored snapshot are skipped.
 */
export function listActiveSessionSnapshots(): DroneSessionSnapshot[] {
  const stmt = getDatabase().prepare(
    "SELECT * FROM swarm_sessions WHERE status = 'active' AND session_snapshot IS NOT NULL"
  );
  const rows = stmt.all() as SwarmSessionRow[];
  return rows
    .map(row => rowToSwarmSession(row).sessionSnapshot)
    .filter((s): s is DroneSessionSnapshot => s !== null);
}

export function createSwarmEvent(event: SwarmEvent): SwarmEvent {
  const stmt = getDatabase().prepare(`
    INSERT INTO swarm_events (id, sessionId, correlationId, type, payload, metadata, createdAt)
    VALUES (@id, @sessionId, @correlationId, @type, @payload, @metadata, @createdAt)
    ON CONFLICT(id) DO NOTHING
  `);

  stmt.run({
    id: event.id,
    sessionId: event.sessionId,
    correlationId: event.correlationId,
    type: event.type,
    payload: event.payload,
    metadata: event.metadata,
    createdAt: event.createdAt,
  });

  return event;
}

export function getSwarmEvents(
  sessionId: string,
  options?: { correlationId?: string; limit?: number; offset?: number }
): SwarmEvent[] {
  let query = 'SELECT * FROM swarm_events WHERE sessionId = ?';
  const params: unknown[] = [sessionId];

  if (options?.correlationId) {
    query += ' AND correlationId = ?';
    params.push(options.correlationId);
  }

  query += ' ORDER BY createdAt ASC';

  if (options?.limit) {
    query += ' LIMIT ?';
    params.push(options.limit);
  }
  if (options?.offset) {
    query += ' OFFSET ?';
    params.push(options.offset);
  }

  const stmt = getDatabase().prepare(query);
  return stmt.all(...params) as SwarmEvent[];
}

export function getSwarmEvent(
  sessionId: string,
  eventId: string
): SwarmEvent | undefined {
  const stmt = getDatabase().prepare(
    'SELECT * FROM swarm_events WHERE sessionId = ? AND id = ?'
  );
  const row = stmt.get(sessionId, eventId) as SwarmEvent | undefined;
  return row;
}

export interface ChatFeedPage {
  events: SwarmEvent[];
  oldestCursor: string | null;
  hasMore: boolean;
}

/**
 * Latest-first keyset page for the chat feed. The cursor is the oldest
 * event's `<createdAt>:<id>`; rows are returned ascending after the
 * DESC fetch so callers can append/prepend directly.
 */
export function getChatFeedEvents(
  sessionId: string,
  limit: number,
  beforeCursor?: string
): ChatFeedPage {
  const deltaKinds = [...STREAM_DELTA_KINDS];
  const placeholders = deltaKinds.map(() => '?').join(', ');
  let where = `WHERE sessionId = ? AND type NOT IN (${placeholders})`;
  const params: unknown[] = [sessionId, ...deltaKinds];
  if (beforeCursor) {
    const sep = beforeCursor.indexOf(':');
    const createdAt = Number(beforeCursor.slice(0, sep));
    const id = beforeCursor.slice(sep + 1);
    where += ' AND (createdAt < ? OR (createdAt = ? AND id < ?))';
    params.push(createdAt, createdAt, id);
  }
  const stmt = getDatabase().prepare(`
    SELECT * FROM swarm_events ${where} ORDER BY createdAt DESC, id DESC LIMIT ?
  `);
  const rows = stmt.all(...params, limit + 1) as SwarmEvent[];
  const hasMore = rows.length > limit;
  const page = rows.slice(0, limit).reverse();
  const oldest = page[0];
  return {
    events: page,
    oldestCursor: oldest ? `${oldest.createdAt}:${oldest.id}` : null,
    hasMore,
  };
}
export function getLatestSwarmEvents(
  sessionId: string,
  limit: number = 10
): SwarmEvent[] {
  const stmt = getDatabase().prepare(`
    SELECT * FROM swarm_events WHERE sessionId = ? ORDER BY createdAt DESC LIMIT ?
  `);
  return stmt.all(sessionId, limit) as SwarmEvent[];
}

export function searchSwarmEvents(query: string): SwarmEvent[] {
  const stmt = getDatabase().prepare(`
    SELECT se.* FROM swarm_events se
    JOIN swarm_events_fts fts ON se.id = fts.rowid
    WHERE swarm_events_fts MATCH ?
    ORDER BY se.createdAt ASC
  `);
  return stmt.all(query) as SwarmEvent[];
}

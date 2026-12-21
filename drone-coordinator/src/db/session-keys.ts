import { getDatabase } from './init.js';

export interface SessionKeyRow {
  identityId: string;
  publicKeyFingerprint: string;
  issuedAt: number;
  updatedAt: number;
}

interface SessionKeyDbRow {
  identity_id: string;
  public_key_fingerprint: string;
  issued_at: number;
  updated_at: number;
}

function rowToSessionKey(row: SessionKeyDbRow): SessionKeyRow {
  return {
    identityId: row.identity_id,
    publicKeyFingerprint: row.public_key_fingerprint,
    issuedAt: row.issued_at,
    updatedAt: row.updated_at,
  };
}

/** The active session key row for an identity, or undefined when none. */
export function getSessionKey(identityId: string): SessionKeyRow | undefined {
  const row = getDatabase()
    .prepare('SELECT * FROM node_session_keys WHERE identity_id = ?')
    .get(identityId) as SessionKeyDbRow | undefined;
  return row ? rowToSessionKey(row) : undefined;
}

/**
 * Upsert the active session key for an identity. Returns the previous row
 * (or undefined) so a caller can detect a replacement.
 */
export function setSessionKey(
  identityId: string,
  fingerprint: string,
  now: number = Date.now()
): SessionKeyRow | undefined {
  const previous = getSessionKey(identityId);
  getDatabase()
    .prepare(
      `INSERT INTO node_session_keys
        (identity_id, public_key_fingerprint, issued_at, updated_at)
       VALUES (@identityId, @fingerprint, @now, @now)
       ON CONFLICT(identity_id) DO UPDATE SET
         public_key_fingerprint = excluded.public_key_fingerprint,
         issued_at = excluded.issued_at,
         updated_at = excluded.updated_at`
    )
    .run({ identityId, fingerprint, now });
  return previous;
}

/** Delete the active session key for an identity. */
export function clearSessionKey(identityId: string): void {
  getDatabase()
    .prepare('DELETE FROM node_session_keys WHERE identity_id = ?')
    .run(identityId);
}

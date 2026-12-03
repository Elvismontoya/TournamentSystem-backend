// Login sessions, in the sesiones table, so a restart doesn't log anyone out. Only the token's
// hash is kept: someone reading the database can't use it to log in.

import { createHash } from 'node:crypto';
import { sql } from '../db/context.ts';

/** A login session as saved: the token's hash (never the token itself). */
export interface StoredSession {
  tokenHash: string;
  userId: string;
  /** Milliseconds since 1970 (Date.now()). */
  expires: number;
}

/** SHA-256 of a token (what is saved and looked up). */
export const tokenHash = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

export async function saveSession(session: StoredSession): Promise<void> {
  await sql().query('INSERT INTO sesiones (token_hash, usuario_id, expira) VALUES ($1, $2, $3)', [
    session.tokenHash,
    session.userId,
    new Date(session.expires).toISOString(),
  ]);
}

export async function findSession(hash: string): Promise<StoredSession | undefined> {
  const row = (
    await sql().query<{ userId: string; expires: number }>(
      `SELECT usuario_id AS "userId", (extract(epoch FROM expira) * 1000)::float8 AS expires
       FROM sesiones WHERE token_hash = $1`,
      [hash],
    )
  ).at(0);
  return row && { tokenHash: hash, userId: row.userId, expires: row.expires };
}

export async function deleteSession(hash: string): Promise<void> {
  await sql().query('DELETE FROM sesiones WHERE token_hash = $1', [hash]);
}

/**
 * Logs an account out everywhere (e.g. after changing its password), but the session `keep`
 * (a token's hash: the one asking, from its profile). Returns how many were closed.
 */
export async function deleteSessionsOf(userId: string, keep?: string): Promise<number> {
  const closed = await sql().query(
    `DELETE FROM sesiones WHERE usuario_id = $1 AND token_hash IS DISTINCT FROM $2
     RETURNING token_hash`,
    [userId, keep ?? null],
  );
  return closed.length;
}

/** The account's sessions still open (not expired). */
export async function countSessionsOf(userId: string): Promise<number> {
  const rows = await sql().query<{ count: number }>(
    'SELECT count(*)::int AS count FROM sesiones WHERE usuario_id = $1 AND expira >= now()',
    [userId],
  );
  return rows.at(0)?.count ?? 0;
}

/** Deletes the sessions already expired. Returns how many. */
export async function deleteExpiredSessions(): Promise<number> {
  const gone = await sql().query('DELETE FROM sesiones WHERE expira < now() RETURNING token_hash');
  return gone.length;
}

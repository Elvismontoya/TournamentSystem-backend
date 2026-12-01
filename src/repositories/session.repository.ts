// Login sessions: in memory, and written to the database when there is one, so a restart
// doesn't log anyone out. Only the token's hash is kept: someone reading the database can't
// use it to log in.

import { createHash } from 'node:crypto';
import { persist } from '../db/persistence.ts';
import type { StoredSession } from '../db/store.ts';

const sessions = new Map<string, StoredSession>();

/** SHA-256 of a session token (what is saved and looked up). */
export const tokenHash = (token: string): string =>
  createHash('sha256').update(token).digest('hex');

/** Replaces the sessions with the saved ones. */
export function replaceSessions(saved: StoredSession[]): void {
  sessions.clear();
  for (const session of saved) sessions.set(session.tokenHash, session);
}

export function saveSession(session: StoredSession): void {
  sessions.set(session.tokenHash, session);
  persist((store) => store.saveSession(session));
}

export function findSession(hash: string): StoredSession | undefined {
  return sessions.get(hash);
}

export function deleteSession(hash: string): void {
  if (!sessions.delete(hash)) return;
  persist((store) => store.deleteSession(hash));
}

/**
 * Logs an account out everywhere (e.g. after changing its password), but the session `keep`
 * (a token's hash: the one asking, from its profile). Returns how many were closed.
 */
export function deleteSessionsOf(userId: string, keep?: string): number {
  let closed = 0;
  for (const session of [...sessions.values()]) {
    if (session.userId === userId && session.tokenHash !== keep) {
      deleteSession(session.tokenHash);
      closed++;
    }
  }
  return closed;
}

/** The account's sessions still open (not expired). */
export function countSessionsOf(userId: string): number {
  const now = Date.now();
  return [...sessions.values()].filter(
    (session) => session.userId === userId && session.expires >= now,
  ).length;
}

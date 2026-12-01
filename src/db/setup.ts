// Starting the storage: with DATABASE_URL, connects to PostgreSQL, loads everything saved into
// the repositories and from then on writes every change there. Without it, the data stays in
// memory (and is lost on restart), as in development and the tests.

import pg from 'pg';
import { replaceAccountTokens } from '../repositories/accountToken.repository.ts';
import { replaceSessions } from '../repositories/session.repository.ts';
import { replaceTournaments } from '../repositories/tournament.repository.ts';
import { replaceUsers } from '../repositories/user.repository.ts';
import { useStore } from './persistence.ts';
import { postgresStore } from './postgresStore.ts';
import type { Store } from './store.ts';

/**
 * Connects to PostgreSQL (Supabase: its "connection string"). DATABASE_SSL=no-verify encrypts
 * the connection without checking the server's certificate (when the provider's certificate
 * chain isn't trusted by Node); otherwise the connection string's sslmode applies.
 */
export async function connectDatabase(
  url = process.env.DATABASE_URL,
  ssl = process.env.DATABASE_SSL,
): Promise<Store | null> {
  if (url === undefined || url.trim() === '') return null;
  const pool = new pg.Pool({
    connectionString: url,
    max: 5,
    ...(ssl === 'no-verify' ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  try {
    await pool.query('SELECT 1');
  } catch (error) {
    await pool.end();
    throw new Error(
      `No se pudo conectar a la base de datos (DATABASE_URL): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return postgresStore(pool, () => pool.end());
}

/**
 * Loads what the database has into the repositories (accounts, tournaments, sessions still
 * valid) and writes there from now on. The fixed accounts (ACCOUNTS) are created or updated;
 * with no tournament saved yet, the example one is created for the first account.
 */
export async function startStorage(store: Store): Promise<void> {
  useStore(store);
  replaceUsers(await store.loadUsers());
  replaceTournaments(await store.loadTournaments());
  await store.deleteExpiredSessions(Date.now());
  replaceSessions(await store.loadSessions());
  replaceAccountTokens(await store.loadAccountTokens());
}

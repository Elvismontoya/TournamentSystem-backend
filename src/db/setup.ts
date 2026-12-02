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
 * Key of the advisory lock that only one backend holds at a time: the data lives in memory,
 * so two backends on the same database would each keep their own copy and overwrite each other.
 */
const INSTANCE_LOCK = 'tournament-system:backend';

/** How long a new backend waits for the previous one to stop (a redeploy), in seconds. */
const LOCK_WAIT_SECONDS = Number(process.env.DB_LOCK_WAIT ?? 60);

const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Takes the single-instance lock on a connection of its own, kept open while the server runs
 * (PostgreSQL releases it when that connection closes: the process stops or dies). Waits for
 * it up to LOCK_WAIT_SECONDS; if another backend still has it, the server doesn't start.
 */
async function takeInstanceLock(pool: pg.Pool): Promise<() => void> {
  const client = await pool.connect();
  const deadline = Date.now() + Math.max(0, LOCK_WAIT_SECONDS) * 1000;
  for (let attempt = 0; ; attempt++) {
    const { rows } = await client.query<{ taken: boolean }>(
      'SELECT pg_try_advisory_lock(hashtext($1)) AS taken',
      [INSTANCE_LOCK],
    );
    if (rows[0]?.taken) break;
    if (Date.now() >= deadline) {
      client.release();
      throw new Error(
        'Otro backend ya está usando esta base de datos. Solo puede correr una instancia a la vez: detén la otra, o espera a que termine de apagarse.',
      );
    }
    if (attempt === 0) console.log('Esperando a que se apague el otro backend que usa la base…');
    await sleep(2000);
  }
  // Without this connection the lock is gone and another backend could start: stop, so the
  // host restarts this one and it takes the lock again.
  client.on('error', (error) => {
    console.error('Se perdió la conexión que asegura una sola instancia:', error.message);
    process.exit(1);
  });
  return () => {
    client.release();
  };
}

/**
 * Supabase's transaction pooler (port 6543) shares connections between clients: a lock taken
 * there isn't this backend's alone. The single-instance lock needs the direct connection or the
 * session pooler (port 5432).
 */
const sharesConnections = (url: string) => /:6543(\/|$|\?)/.test(url);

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
    // One more than the queries need: the lock keeps one.
    max: 6,
    ...(ssl === 'no-verify' ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  let releaseLock: () => void = () => {
    // No lock taken (transaction pooler).
  };
  try {
    await pool.query('SELECT 1');
    if (sharesConnections(url)) {
      console.warn(
        'DATABASE_URL usa el pooler de transacciones (puerto 6543): no se puede asegurar una sola instancia del backend. Usa la conexión directa o el pooler de sesión (puerto 5432).',
      );
    } else {
      releaseLock = await takeInstanceLock(pool);
    }
  } catch (error) {
    await pool.end();
    throw new Error(
      `No se pudo conectar a la base de datos (DATABASE_URL): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  return postgresStore(pool, async () => {
    releaseLock();
    await pool.end();
  });
}

/** Loads what the database has into the repositories (accounts, tournaments, sessions, links). */
async function loadAll(store: Store): Promise<void> {
  const [users, tournaments, sessions, tokens] = await Promise.all([
    store.loadUsers(),
    store.loadTournaments(),
    store.loadSessions(),
    store.loadAccountTokens(),
  ]);
  replaceUsers(users);
  replaceTournaments(tournaments);
  replaceSessions(sessions);
  replaceAccountTokens(tokens);
}

/**
 * Loads what the database has into the repositories (accounts, tournaments, sessions still
 * valid) and writes there from now on; after a failed write, it is loaded again from there.
 * The fixed accounts (ACCOUNTS) are created or updated; with no tournament saved yet, the
 * example one is created for the first account.
 */
export async function startStorage(store: Store): Promise<void> {
  useStore(store, () => loadAll(store));
  await store.deleteExpiredSessions(Date.now());
  await loadAll(store);
}

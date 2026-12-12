// Starting the storage: connects to PostgreSQL (DATABASE_URL), brings the schema up to date,
// reads the catalogs and creates the fixed accounts (ACCOUNTS) and, in an empty database
// outside production, the example tournament. Nothing lives in memory: several backends can
// share the database.

import type pg from 'pg';
import { DEFAULT_PROGRAM_MINUTES, type Tournament } from '../models/tournament.ts';
import { EXAMPLE_SETTINGS, EXAMPLE_TOURNAMENT, examplePlayers } from '../data/exampleTournament.ts';
import { sortByRanking } from '../domain/players.ts';
import { deleteExpiredAccountTokens } from '../repositories/accountToken.repository.ts';
import { deleteExpiredAttempts } from '../repositories/attempt.repository.ts';
import { deleteExpiredSessions } from '../repositories/session.repository.ts';
import { anyTournament, saveTournament } from '../repositories/tournament.repository.ts';
import { seedAccounts } from '../repositories/user.repository.ts';
import { loadCatalogs } from './catalog.ts';
import { inTransaction } from './context.ts';
import { pgDatabase, type Database } from './database.ts';
import { migrate, type MigrationClient } from './migrations.ts';
import { fillMissingSummaries } from './tournamentMapper.ts';

/** Key of the lock two backends starting at once take turns on, to migrate one at a time. */
const MIGRATION_LOCK = 'tournament-system:migrations';

/** The migrations on any database (PGlite in the tests: a single connection, no lock needed). */
export function migrationClient(db: Database): MigrationClient {
  return {
    query: (text, params) => db.transaction((sql) => sql.query(text, params)),
    exec: (script) => db.exec(script),
  };
}

/** Migrates on one connection of the pool, holding the lock (another backend waits). */
async function migrateLocked(pool: pg.Pool): Promise<number[]> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock(hashtext($1))', [MIGRATION_LOCK]);
    return await migrate({
      query: async (text, params) => (await client.query(text, params)).rows as unknown[],
      exec: async (script) => {
        await client.query(script);
      },
    });
  } finally {
    await client.query('SELECT pg_advisory_unlock(hashtext($1))', [MIGRATION_LOCK]).catch(() => {
      // The connection broke: PostgreSQL released the lock with it.
    });
    client.release();
  }
}

/**
 * Connects to PostgreSQL (a local one in development; Supabase or another in production) and
 * brings its schema up to date. DATABASE_SSL=no-verify encrypts the connection without checking
 * the server's certificate; otherwise the connection string's sslmode applies.
 */
export async function openDatabase(
  url = process.env.DATABASE_URL,
  ssl = process.env.DATABASE_SSL,
): Promise<Database> {
  if (url === undefined || url.trim() === '') {
    throw new Error(
      'Falta DATABASE_URL: la conexión a PostgreSQL (ej.: postgres://usuario:clave@localhost:5432/torneos).',
    );
  }
  const db = pgDatabase(url, ssl);
  try {
    await db.pool.query('SELECT 1');
  } catch (error) {
    await db.close();
    throw new Error(
      `No se pudo conectar a la base de datos (DATABASE_URL): ${error instanceof Error ? error.message : String(error)}`,
      { cause: error },
    );
  }
  try {
    const applied = await migrateLocked(db.pool);
    if (applied.length > 0) {
      console.log(`Base de datos actualizada (migraciones ${applied.join(', ')}).`);
    }
  } catch (error) {
    // The server doesn't start on a schema it doesn't know.
    await db.close();
    throw error;
  }
  return db;
}

/** The example tournament, owned by `ownerId`. */
function exampleTournament(ownerId: string): Tournament {
  return {
    ...EXAMPLE_TOURNAMENT,
    ownerId,
    settings: structuredClone(EXAMPLE_SETTINGS),
    players: sortByRanking(examplePlayers()),
    pairs: [],
    teams: [],
    stages: {},
    program: { days: [], minutes: { ...DEFAULT_PROGRAM_MINUTES } },
    eventCodes: {},
  };
}

/**
 * What the server needs on start, once migrated: the catalogs, the fixed accounts (created or
 * updated) and, with no tournament at all and outside production, the example one for the
 * first account. Expired sessions and links are removed too.
 */
export async function prepareData(db: Database): Promise<void> {
  await db.transaction(loadCatalogs);
  // Tournaments saved before they stored their summary (Mi perfil): worked out once.
  const summed = await db.transaction(fillMissingSummaries);
  if (summed > 0) console.log(`Resumen calculado para ${String(summed)} torneos.`);
  await inTransaction(db, async () => {
    const owner = await seedAccounts();
    if (process.env.NODE_ENV !== 'production' && !(await anyTournament())) {
      saveTournament(exampleTournament(owner.id));
    }
  });
  await cleanExpired(db);
}

/** Deletes the sessions, email links and attempt counts already expired. */
export async function cleanExpired(db: Database): Promise<void> {
  const [sessions, links, attempts] = await inTransaction(db, async () => [
    await deleteExpiredSessions(),
    await deleteExpiredAccountTokens(),
    await deleteExpiredAttempts(),
  ]);
  if (sessions + links + attempts > 0) {
    console.log(
      `Limpieza: ${String(sessions)} sesiones, ${String(links)} enlaces de correo y ${String(attempts)} contadores de intentos vencidos.`,
    );
  }
}

/** Runs the cleanup every hour; the timer doesn't keep the process alive on its own. */
export function startHourlyCleanup(db: Database, every = 60 * 60 * 1000): () => void {
  const timer = setInterval(() => {
    cleanExpired(db).catch((error: unknown) => {
      console.error('No se pudo limpiar sesiones vencidas:', error);
    });
  }, every);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}

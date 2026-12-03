// The connection to PostgreSQL, the same for the real server (pg: a local PostgreSQL or
// Supabase) and the tests (PGlite: PostgreSQL inside Node). Everything goes through
// `transaction`: one connection, BEGIN … COMMIT, and ROLLBACK if anything fails.

import type { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

/** Runs SQL on the connection of a transaction. */
export interface Sql {
  /** The rows of a query, typed as the columns it selects. */
  query<Row = Record<string, unknown>>(text: string, params?: unknown[]): Promise<Row[]>;
}

export interface Database {
  /** Runs `work` in a transaction: committed if it resolves, rolled back if it throws. */
  transaction<T>(work: (sql: Sql) => Promise<T>): Promise<T>;
  /**
   * Runs a script of several statements as one implicit transaction (all or nothing): the
   * migrations.
   */
  exec(script: string): Promise<void>;
  close(): Promise<void>;
}

/**
 * node-postgres gives DATE columns as JavaScript dates at local midnight, which shift by the
 * time zone. Dates and times are read as text everywhere instead (the queries cast them), and
 * this keeps a missed cast from going unnoticed: DATE stays the text PostgreSQL sends.
 */
pg.types.setTypeParser(pg.types.builtins.DATE, (value: string) => value);

/**
 * PostgreSQL through node-postgres. DATABASE_SSL=no-verify encrypts the connection without
 * checking the server's certificate (when the provider's chain isn't trusted by Node);
 * otherwise the connection string's sslmode applies.
 */
export function pgDatabase(url: string, ssl?: string): Database & { pool: pg.Pool } {
  const pool = new pg.Pool({
    connectionString: url,
    max: Number(process.env.DATABASE_POOL ?? 10),
    ...(ssl === 'no-verify' ? { ssl: { rejectUnauthorized: false } } : {}),
  });
  return {
    pool,
    async transaction(work) {
      const client = await pool.connect();
      const sql: Sql = {
        async query<Row>(text: string, params?: unknown[]) {
          const result = await client.query(text, params);
          return result.rows as Row[];
        },
      };
      try {
        await client.query('BEGIN');
        const value = await work(sql);
        await client.query('COMMIT');
        return value;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async exec(script) {
      // Without parameters pg uses the simple query protocol: several statements, one
      // implicit transaction.
      await pool.query(script);
    },
    close: () => pool.end(),
  };
}

/**
 * PGlite (tests): a single connection, so transactions take turns; a request waits for the
 * one before to finish, as a row lock would make it wait on a real server.
 */
export function pgliteDatabase(db: PGlite): Database {
  let turn: Promise<unknown> = Promise.resolve();
  const inTurn = <T>(work: () => Promise<T>): Promise<T> => {
    const result = turn.then(work);
    turn = result.catch(() => undefined);
    return result;
  };
  const sql: Sql = {
    async query<Row>(text: string, params?: unknown[]) {
      const result = await db.query<Row>(text, params);
      return result.rows;
    },
  };
  return {
    transaction: (work) =>
      inTurn(async () => {
        await db.query('BEGIN');
        try {
          const value = await work(sql);
          await db.query('COMMIT');
          return value;
        } catch (error) {
          await db.query('ROLLBACK').catch(() => undefined);
          throw error;
        }
      }),
    exec: (script) =>
      inTurn(async () => {
        await db.exec(script);
      }),
    close: () => inTurn(() => db.close()),
  };
}

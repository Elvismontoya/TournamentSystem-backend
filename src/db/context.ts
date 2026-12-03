// The unit of work of a request: everything it reads and writes goes through one transaction.
// The tournament in the URL is read from its tables (locked, if the request changes things),
// the services change it in memory with the rules of domain/, and before the answer goes out
// only the rows that changed are written and the transaction is committed. An answer with an
// error (status 400 or more) rolls everything back: nothing half done stays.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler, Response } from 'express';
import type { Database, Sql } from './database.ts';
import {
  deleteTournamentRows,
  saveTournamentRows,
  type LoadedTournament,
} from './tournamentMapper.ts';

export interface Work {
  sql: Sql;
  /** Who is asking (for the audit trail), once the session is read. */
  userId: string | null;
  /** Tournaments read in this unit of work, by slug (null: there is none with it). */
  tournaments: Map<string, LoadedTournament | null>;
  /** Tournaments changed (by slug): written before the commit. */
  dirty: Set<string>;
  /** Tournaments deleted. */
  deleted: Map<string, LoadedTournament>;
  /** Commit even if the answer is an error (what was done must stay: an email that failed). */
  keep: boolean;
  /** What to do once the transaction is committed (send an email with a link just saved). */
  committed: (() => void)[];
}

const storage = new AsyncLocalStorage<Work>();

function newWork(sql: Sql): Work {
  return {
    sql,
    userId: null,
    tournaments: new Map(),
    dirty: new Set(),
    deleted: new Map(),
    keep: false,
    committed: [],
  };
}

/** Runs the work waiting for the commit. */
function afterCommitted(work: Work): void {
  for (const task of work.committed) task();
}

/** The unit of work running now. Everything that reads or writes data runs inside one. */
export function currentWork(): Work {
  const work = storage.getStore();
  if (!work) throw new Error('Acceso a datos fuera de una transacción (unitOfWork/inTransaction).');
  return work;
}

/** The SQL of the transaction running now. */
export const sql = (): Sql => currentWork().sql;

/** What is done so far stays, even if the answer ends up being an error. */
export function keepChanges(): void {
  currentWork().keep = true;
}

/** Runs `task` once this transaction is committed (never, if it is rolled back). */
export function afterCommit(task: () => void): void {
  currentWork().committed.push(task);
}

/** Writes the tournaments changed or deleted (before the commit). */
async function flush(work: Work): Promise<void> {
  for (const loaded of work.deleted.values()) {
    await deleteTournamentRows(work.sql, loaded, work.userId);
  }
  for (const slug of work.dirty) {
    const loaded = work.tournaments.get(slug);
    if (loaded && !work.deleted.has(slug)) {
      await saveTournamentRows(work.sql, loaded, work.userId);
    }
  }
  work.dirty.clear();
  work.deleted.clear();
}

/** Runs `task` in a transaction of its own, outside a request (start, cleanup, tests). */
export async function inTransaction<T>(db: Database, task: () => Promise<T>): Promise<T> {
  const { value, work } = await db.transaction(async (transaction) => {
    const current = newWork(transaction);
    const result = await storage.run(current, task);
    await flush(current);
    return { value: result, work: current };
  });
  afterCommitted(work);
  return value;
}

/** The answer of a request whose changes must not stay. */
class Rollback extends Error {
  readonly body: unknown;
  constructor(body: unknown) {
    super('rollback');
    this.body = body;
  }
}

const NOT_SAVED =
  'No se pudo guardar el cambio en la base de datos. Vuelve a intentarlo en un momento.';
const CONFLICT = 'El cambio choca con datos guardados mientras tanto. Recarga e intenta de nuevo.';
const INVALID =
  'Un dato no cumple las reglas de la base de datos (largo o formato) y no se guardó nada.';

/**
 * SQLSTATE of the constraints another request can break meanwhile: a unique value taken, a
 * referenced row deleted, an exclusion. Any other (a CHECK, a NOT NULL) is a value the rules
 * let through by mistake.
 */
const CONFLICT_CODES = new Set(['23505', '23503', '23P01']);

/**
 * Middleware: each request runs in a transaction. Its answer is held until the changes are
 * written and committed; an error answer rolls them back. If the commit fails, the answer is
 * replaced by an error: the client never sees as saved what isn't.
 */
export function unitOfWork(db: Database): RequestHandler {
  return (_request, response, next) => {
    const send = response.send.bind(response);
    let answer: (body: unknown) => void = () => undefined;
    const answered = new Promise<unknown>((resolve) => {
      answer = resolve;
    });
    let held = false;
    response.send = ((body?: unknown) => {
      if (held) return send(body);
      held = true;
      answer(body);
      return response;
    }) as Response['send'];

    let work: Work | null = null;
    db.transaction(async (transaction) => {
      const current = newWork(transaction);
      work = current;
      storage.run(current, () => {
        next();
      });
      const body = await answered;
      if (response.statusCode >= 400 && !current.keep) throw new Rollback(body);
      await flush(current);
      return body;
    }).then(
      (body) => {
        if (work) afterCommitted(work);
        send(body);
      },
      (error: unknown) => {
        if (error instanceof Rollback) {
          send(error.body);
          return;
        }
        // Always logged: the database says which constraint and which row.
        console.error('No se pudo guardar en la base de datos:', error);
        const code = (error as { code?: unknown }).code;
        const constraint = typeof code === 'string' && code.startsWith('23');
        const conflict = constraint && CONFLICT_CODES.has(code);
        response.status(conflict ? 409 : constraint ? 422 : 503).type('json');
        send(JSON.stringify({ error: conflict ? CONFLICT : constraint ? INVALID : NOT_SAVED }));
      },
    );
  };
}

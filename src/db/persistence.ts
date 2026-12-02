// The writes to the database, one after another in the order they were made (so the last
// change of a tournament is the one that stays). Each write is tried up to 3 times.
//
// A request's answer waits for its writes (waitForWrites, in app.ts): it goes out only once the
// change is saved. If a write still fails, the answer is a 503 ("not saved") and the data in
// memory — already changed — is reloaded from the database, so memory and database never
// disagree. While the database can't be reached to reload, every request gets a 503 instead of
// data that may not be saved.

import { AsyncLocalStorage } from 'node:async_hooks';
import type { RequestHandler, Response } from 'express';
import type { Store } from './store.ts';

let store: Store | null = null;
/** Loads everything from the database into memory again (db/setup.ts). */
let reloadAll: (() => Promise<void>) | null = null;
let queue: Promise<void> = Promise.resolve();
/** A write failed for good: memory has changes the database doesn't. */
let outOfSync = false;
let resyncing: Promise<void> | null = null;

/** The writes started by the request being handled (to wait for them before answering). */
const requestWrites = new AsyncLocalStorage<Promise<void>[]>();

const ATTEMPTS = 3;
const sleep = (ms: number) =>
  new Promise((resolve) => {
    setTimeout(resolve, ms);
  });

/** The database to write to (null: memory only), and how to reload everything from it. */
export function useStore(next: Store | null, reload: (() => Promise<void>) | null = null): void {
  store = next;
  reloadAll = reload;
  outOfSync = false;
}

async function withRetries(write: () => Promise<void>): Promise<void> {
  let failure: unknown;
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    try {
      await write();
      return;
    } catch (error) {
      failure = error;
      if (attempt < ATTEMPTS) await sleep(150 * attempt);
    }
  }
  throw failure;
}

/** Queues a write to the database, if there is one. */
export function persist(write: (store: Store) => Promise<void>): void {
  const current = store;
  if (!current) return;
  const done = queue.then(() => withRetries(() => write(current)));
  queue = done.catch((error: unknown) => {
    console.error('No se pudo guardar un cambio en la base de datos:', error);
    outOfSync = true;
  });
  requestWrites.getStore()?.push(done);
}

/** Resolves once every queued write is done (before closing, and in tests). */
export function flushWrites(): Promise<void> {
  return queue;
}

/**
 * After a failed write: once the queue is done, loads everything from the database again.
 * True when memory and database agree (nothing to do, or reloaded).
 */
async function resync(): Promise<boolean> {
  if (!outOfSync || !reloadAll) return true;
  const reload = reloadAll;
  resyncing ??= (async () => {
    try {
      await queue;
      await reload();
      outOfSync = false;
      console.log('Datos recargados desde la base de datos.');
    } catch (error) {
      console.error('No se pudo recargar desde la base de datos:', error);
    } finally {
      resyncing = null;
    }
  })();
  await resyncing;
  return !outOfSync;
}

const NOT_SAVED =
  'No se pudo guardar el cambio en la base de datos. Vuelve a intentarlo en un momento.';
const NO_DATABASE = 'No hay conexión con la base de datos. Vuelve a intentarlo en un momento.';

function sendError(response: Response, send: Response['send'], message: string): void {
  response.status(503).type('json');
  send(JSON.stringify({ error: message }));
}

/**
 * Middleware: the answer of a request waits for the writes it started. Saved → it goes out as
 * it was; not saved → a 503, and memory is reloaded from the database. Without a database it
 * does nothing.
 */
export const waitForWrites: RequestHandler = (_request, response, next) => {
  if (!store) {
    next();
    return;
  }
  void (async () => {
    // Memory has unsaved changes from an earlier failure: reload before answering anything.
    if (!(await resync())) {
      sendError(response, response.send.bind(response), NO_DATABASE);
      return;
    }
    const writes: Promise<void>[] = [];
    const send = response.send.bind(response);
    let waiting = false;
    response.send = ((body?: unknown) => {
      if (waiting || writes.length === 0) return send(body);
      waiting = true;
      Promise.all(writes).then(
        () => send(body),
        async () => {
          await resync();
          sendError(response, send, NOT_SAVED);
        },
      );
      return response;
    }) as Response['send'];
    requestWrites.run(writes, next);
  })();
};

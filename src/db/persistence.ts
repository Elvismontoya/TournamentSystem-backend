// The writes to the database, one after another in the order they were made (so the last
// change of a tournament is the one that stays). The request doesn't wait for them: the data
// is already changed in memory. A failed write is logged and the next ones go on.

import type { Store } from './store.ts';

let store: Store | null = null;
let queue: Promise<void> = Promise.resolve();

/** The database to write to (null: memory only). */
export function useStore(next: Store | null): void {
  store = next;
}

/** Queues a write to the database, if there is one. */
export function persist(write: (store: Store) => Promise<void>): void {
  const current = store;
  if (!current) return;
  queue = queue
    .then(() => write(current))
    .catch((error: unknown) => {
      console.error('No se pudo guardar un cambio en la base de datos:', error);
    });
}

/** Resolves once every queued write is done (before closing, and in tests). */
export function flushWrites(): Promise<void> {
  return queue;
}

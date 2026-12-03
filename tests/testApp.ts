// The app for the tests: on PGlite (PostgreSQL inside Node, in memory), migrated and prepared
// as the real server does it (fixed accounts from ACCOUNTS, the example tournament).

import type { AddressInfo } from 'node:net';
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/app.ts';
import { pgliteDatabase, type Database } from '../src/db/database.ts';
import { migrate } from '../src/db/migrations.ts';
import { migrationClient, prepareData } from '../src/db/setup.ts';

/** An empty database with the schema. */
export async function testDatabase(): Promise<Database> {
  const db = pgliteDatabase(new PGlite());
  await migrate(migrationClient(db));
  return db;
}

export interface TestApp {
  /** "http://localhost:port/api" */
  api: string;
  db: Database;
  /** Stops the server; the database stays open (another app can start on it). */
  stop: () => Promise<void>;
}

/** Starts the app on `db` (a new database if none is given), prepared as on start. */
export async function startTestApp(given?: Database): Promise<TestApp> {
  const db = given ?? (await testDatabase());
  await prepareData(db);
  const server = createApp(db).listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  return {
    api: `http://localhost:${String((server.address() as AddressInfo).port)}/api`,
    db,
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => {
          resolve();
        });
        server.closeAllConnections();
      }),
  };
}

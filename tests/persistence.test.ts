// Storage tests on a real PostgreSQL (PGlite: PostgreSQL running inside Node, in memory). The
// API changes data, then everything is read back from the database as after a restart.
// Run with: npm test

import assert from 'node:assert/strict';
import type { AddressInfo } from 'node:net';
import { after, before, describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import type { Store } from '../src/db/store.ts';

const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };
const EXAMPLE = 'open-nacional-2026';
const CATEGORY = `/categorias/${encodeURIComponent('Mayores · Masculino')}`;

let db: PGlite;
let store: Store;
let api = '';
let close: () => void = () => undefined;
let startStorage: (store: Store) => Promise<void>;
let flushWrites: () => Promise<void>;

type Json = Record<string, unknown>;

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return { status: response.status, data: (text === '' ? {} : JSON.parse(text)) as Json };
}

interface GroupPlayers {
  categories: { groupStage: { groups: { players: { id: string; name: string }[] }[] } | null }[];
}

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([OWNER]);
  db = new PGlite();
  const { postgresStore } = await import('../src/db/postgresStore.ts');
  ({ startStorage } = await import('../src/db/setup.ts'));
  ({ flushWrites } = await import('../src/db/persistence.ts'));
  store = await postgresStore(db, () => db.close());
  await startStorage(store);
  const { createApp } = await import('../src/app.ts');
  const server = createApp().listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  api = `http://localhost:${String((server.address() as AddressInfo).port)}/api`;
  close = () => server.close();
});
after(async () => {
  close();
  await flushWrites();
  await db.close();
});

describe('Datos guardados en PostgreSQL', () => {
  it('cuentas, sesiones y torneos siguen ahí después de reiniciar', async () => {
    // The fixed account and the example tournament are created in the empty database.
    await flushWrites();
    const users = await db.query<{ email: string; password_hash: string }>(
      'SELECT email, password_hash FROM usuarios',
    );
    assert.deepEqual(
      users.rows.map((row) => row.email),
      [OWNER.email],
    );
    assert.ok(!users.rows[0]?.password_hash.includes(OWNER.password));

    const login = await call('POST', '/sesion', null, {
      email: OWNER.email,
      password: OWNER.password,
    });
    const token = String(login.data.token);
    const stage = `/torneos/${EXAMPLE}${CATEGORY}`;
    await call('POST', `${stage}/grupos/sorteo`, token, { groupSize: 4 });
    const created = await call('POST', '/torneos', token, {
      name: 'Copa guardada',
      sport: 'Tenis de mesa',
      format: 'Grupos + eliminación',
      modalities: ['Individual'],
      categories: ['Sub 11'],
      divisions: ['Mixto'],
      startDate: '2026-12-05',
      endDate: null,
      location: '',
      tables: 4,
      defaultGroupSize: 3,
      qualifiersPerGroup: 1,
      seeded: false,
      scoring: 'sets',
      setsPerMatch: 5,
      gamePoints: 11,
      winMargin: 2,
      knockoutSetsPerMatch: 5,
      thirdPlaceMatch: true,
      pointsWin: 2,
      pointsLoss: 1,
      pointsWalkover: 0,
    });
    assert.equal(created.status, 201, JSON.stringify(created.data));
    await flushWrites();

    // Only the token's hash is in the database.
    const sessions = await db.query<{ token_hash: string }>('SELECT token_hash FROM sesiones');
    assert.equal(sessions.rows.length, 1);
    assert.notEqual(sessions.rows[0]?.token_hash, token);

    // "Restart": everything is read back from the database.
    await startStorage(store);
    const mine = await call('GET', '/torneos', token);
    assert.equal(mine.status, 200, 'la sesión sigue abierta');
    const names = (mine.data as unknown as { name: string }[]).map((entry) => entry.name);
    assert.deepEqual(names.toSorted(), ['Copa guardada', 'Open Nacional 2026'].toSorted());

    const reloaded = await call('GET', `/torneos/${EXAMPLE}`, token);
    const groups = (reloaded.data as unknown as GroupPlayers).categories[0]?.groupStage?.groups;
    assert.ok(groups && groups.length > 0, 'los grupos sorteados siguen');

    // A player edited after the restart changes in its group too (same object again).
    const [first] = groups[0]?.players ?? [];
    assert.ok(first);
    const players = (reloaded.data as unknown as { players: Json[] }).players;
    const player = players.find((entry) => entry.id === first.id);
    assert.ok(player);
    const edited = await call('PUT', `/torneos/${EXAMPLE}/participantes/${first.id}`, token, {
      ...player,
      name: 'Nombre Cambiado',
    });
    assert.equal(edited.status, 200);
    const after = (edited.data as unknown as GroupPlayers).categories[0]?.groupStage?.groups[0];
    assert.equal(after?.players.find((entry) => entry.id === first.id)?.name, 'Nombre Cambiado');

    // Logging out removes the session from the database.
    await call('DELETE', '/sesion', token);
    await flushWrites();
    const left = await db.query('SELECT token_hash FROM sesiones');
    assert.equal(left.rows.length, 0);
    await startStorage(store);
    assert.equal((await call('GET', '/torneos', token)).status, 401);
  });

  it('las tablas tienen RLS: la API pública de Supabase no las ve', async () => {
    const tables = await db.query<{ tablename: string; rowsecurity: boolean }>(
      "SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = 'public'",
    );
    assert.ok(tables.rows.length >= 4);
    for (const table of tables.rows) assert.ok(table.rowsecurity, `${table.tablename} sin RLS`);
  });

  it('un cambio que no se pudo guardar responde 503 y no queda en memoria', async () => {
    // A database that fails to save tournaments while `failing` is on.
    let failing = false;
    const flaky: Store = {
      ...store,
      saveTournament: async (tournament) => {
        if (failing) throw new Error('la base no responde');
        await store.saveTournament(tournament);
      },
    };
    await startStorage(flaky);
    const login = await call('POST', '/sesion', null, {
      email: OWNER.email,
      password: OWNER.password,
    });
    const token = String(login.data.token);
    const before = await call('GET', '/torneos', token);
    const count = (before.data as unknown as unknown[]).length;

    const tournament = (name: string) => ({
      name,
      sport: 'Tenis de mesa',
      format: 'Grupos + eliminación',
      modalities: ['Individual'],
      categories: ['Sub 11'],
      divisions: ['Mixto'],
      startDate: '2026-12-05',
      endDate: null,
      location: '',
      tables: 4,
      defaultGroupSize: 3,
      qualifiersPerGroup: 1,
      seeded: false,
      scoring: 'sets',
      setsPerMatch: 5,
      gamePoints: 11,
      winMargin: 2,
      knockoutSetsPerMatch: 5,
      thirdPlaceMatch: true,
      pointsWin: 2,
      pointsLoss: 1,
      pointsWalkover: 0,
    });

    failing = true;
    const created = await call('POST', '/torneos', token, tournament('Copa perdida'));
    assert.equal(created.status, 503, JSON.stringify(created.data));
    assert.match(String(created.data.error), /No se pudo guardar/);

    // Memory was reloaded from the database: the tournament that wasn't saved isn't there.
    failing = false;
    const after = await call('GET', '/torneos', token);
    assert.equal(after.status, 200);
    const names = (after.data as unknown as { name: string }[]).map((entry) => entry.name);
    assert.equal(names.length, count);
    assert.ok(!names.includes('Copa perdida'));

    // Once the database answers again, changes are saved as usual.
    const saved2 = await call('POST', '/torneos', token, tournament('Copa guardada 2'));
    assert.equal(saved2.status, 201, JSON.stringify(saved2.data));
    const saved = await db.query("SELECT 1 FROM torneos WHERE nombre = 'Copa guardada 2'");
    assert.equal(saved.rows.length, 1, 'ya estaba en la base al responder');
  });
});

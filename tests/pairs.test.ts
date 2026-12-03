// Pairs of doubles and mixed doubles through the API: formed from the federation's labels
// (DB, DX) on import, by hand, changed and separated. Dobles and Dobles mixtos aren't available
// in the catalog yet, so this test's database turns them on before the app starts.
// Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Database } from '../src/db/database.ts';
import { startTestApp, testDatabase } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };

let api = '';
let auth = '';
let db: Database | null = null;
let close: () => Promise<void> = () => Promise.resolve();

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([OWNER]);
  const database = await testDatabase();
  await database.transaction((sql) =>
    sql.query(
      "UPDATE modalidades SET disponible = true WHERE nombre IN ('Dobles', 'Dobles mixtos')",
    ),
  );
  const app = await startTestApp(database);
  api = app.api;
  db = database;
  close = async () => {
    await app.stop();
    await database.close();
  };
  const response = await fetch(`${api}/sesion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(OWNER),
  });
  auth = `Bearer ${((await response.json()) as { token: string }).token}`;
});
after(async () => {
  await close();
});

async function request(method: string, path: string, data?: unknown) {
  const response = await fetch(`${api}/torneos${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: auth },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  return { status: response.status, data: (await response.json()) as Record<string, unknown> };
}

interface PlayerData {
  id: string;
  name: string;
  modalities: { individual: boolean; doubles: string | null; mixed: string | null };
}
interface PairData {
  id: string;
  modality: string;
  category: string;
  label: string | null;
  members: PlayerData[];
}
interface ViewData {
  players: PlayerData[];
  pairs: PairData[];
  categories: { name: string; registered: number }[];
}

const settings = {
  name: 'Nacional de dobles',
  sport: 'Tenis de mesa',
  format: 'Grupos + eliminación',
  modalities: ['Individual', 'Dobles', 'Dobles mixtos'],
  categories: ['Sub 13', 'Sub 15'],
  divisions: ['Masculino', 'Femenino'],
  startDate: '2026-12-05',
  endDate: null,
  location: '',
  tables: 4,
  defaultGroupSize: 3,
  seeded: true,
  setsPerMatch: 5,
  knockoutSetsPerMatch: 5,
  pointsWin: 2,
  pointsLoss: 1,
  pointsWalkover: 0,
};

const names = (pair: PairData) => pair.members.map((member) => member.name).join(' / ');
const playerNamed = (view: ViewData, name: string) => {
  const found = view.players.find((player) => player.name === name);
  assert.ok(found, `${name} no está inscrito`);
  return found;
};
const registered = (view: ViewData, key: string) =>
  view.categories.find((competition) => competition.name === key)?.registered;

describe('Parejas de dobles y mixtos', () => {
  const id = '/nacional-de-dobles';
  let view: ViewData;

  it('al importar, DB y DX forman las parejas (misma liga, categoría y etiqueta)', async () => {
    assert.equal((await request('POST', '', settings)).status, 201);
    const rows = [
      ['NOMBRE', 'LIGA', 'GENERO', 'IND', 'DB', 'DX', 'CATEG'],
      ['Ana', 'JERICÓ', 'F', 'X', 'DF1', 'DX1', 'PREJUVENIL'],
      // Doubles only (no X in IND): registered, without individual.
      ['Bea', 'Jericó', 'F', '', 'DF1', '', 'PREJUVENIL'],
      ['Carlos', 'JERICÓ', 'M', 'X', '', 'DX1', 'PREJUVENIL'],
      // DM1 alone in Sub 13, and another DM1 of the league alone in Sub 15.
      ['Dani', 'JERICÓ', 'M', 'X', 'DM1', '', 'PREJUVENIL'],
      ['Elías', 'JERICÓ', 'M', '', 'DM1', '', 'JUVENIL'],
      // Nothing to play (a team only): skipped.
      ['Fabio', 'AMAGÁ', 'M', '', '', '', 'JUVENIL'],
    ];
    const url = `${id}/participantes/importar`;
    const preview = await request('POST', url, { rows, dryRun: true });
    assert.deepEqual(preview.data.errors, []);
    assert.equal(preview.data.skipped, 1);
    assert.deepEqual(preview.data.pairs, [
      { modality: 'Dobles', category: 'Sub 13', label: 'DF1', names: ['Ana', 'Bea'] },
      { modality: 'Dobles mixtos', category: 'Sub 13', label: 'DX1', names: ['Ana', 'Carlos'] },
    ]);
    assert.deepEqual(preview.data.pairNotices, [
      'DM1 de JERICÓ (Sub 13): Dani no tiene pareja en su categoría. Hay otro DM1 de JERICÓ en Sub 15 (Elías): si juegan juntos, arma la pareja a mano.',
      'DM1 de JERICÓ (Sub 15): Elías no tiene pareja en su categoría. Hay otro DM1 de JERICÓ en Sub 13 (Dani): si juegan juntos, arma la pareja a mano.',
    ]);

    const imported = await request('POST', url, { rows });
    assert.equal(imported.status, 201);
    view = imported.data.view as ViewData;
    assert.deepEqual(view.pairs.map(names), ['Ana / Bea', 'Ana / Carlos']);
    assert.equal(playerNamed(view, 'Bea').modalities.individual, false);
    // Bea plays only doubles: not in Individual; each pair is one participant of its own.
    assert.equal(registered(view, 'Sub 13 · Femenino'), 1);
    assert.equal(registered(view, 'Dobles · Sub 13 · Femenino'), 1);
    assert.equal(registered(view, 'Mixtos · Sub 13'), 1);
    assert.equal(registered(view, 'Dobles · Sub 15 · Masculino'), 0);

    // The same file again: those pairs exist, nobody new.
    const again = await request('POST', url, { rows, dryRun: true });
    assert.deepEqual(again.data.pairs, []);
  });

  it('a mano: dos categorías juegan la mayor; cada uno en una sola pareja por modalidad', async () => {
    const dani = playerNamed(view, 'Dani').id;
    const elias = playerNamed(view, 'Elías').id;
    const ana = playerNamed(view, 'Ana').id;
    const carlos = playerNamed(view, 'Carlos').id;
    const url = `${id}/parejas`;

    const created = await request('POST', url, { modality: 'Dobles', playerIds: [dani, elias] });
    assert.equal(created.status, 201);
    const added = created.data.added as PairData;
    assert.equal(added.category, 'Sub 15');
    assert.equal(added.label, null);
    view = created.data.view as ViewData;
    assert.equal(registered(view, 'Dobles · Sub 15 · Masculino'), 1);

    // Already in a doubles pair.
    const twice = await request('POST', url, { modality: 'Dobles', playerIds: [dani, carlos] });
    assert.equal(twice.status, 409);
    assert.match(String(twice.data.error), /Dani ya juega dobles con Elías/);
    // Doubles: same gender; mixed: a man and a woman.
    const mixedUp = await request('POST', url, { modality: 'Dobles', playerIds: [ana, carlos] });
    assert.equal(mixedUp.status, 400);
    const sameGender = await request('POST', url, {
      modality: 'Dobles mixtos',
      playerIds: [dani, elias],
    });
    assert.equal(sameGender.status, 400);
    assert.equal(
      (await request('POST', url, { modality: 'Equipos', playerIds: [dani, elias] })).status,
      400,
    );
    assert.equal(
      (await request('POST', url, { modality: 'Dobles', playerIds: [dani] })).status,
      400,
    );
  });

  it('cambiar un integrante recalcula la categoría y queda en la auditoría', async () => {
    const pair = view.pairs.find((candidate) => names(candidate) === 'Dani / Elías');
    assert.ok(pair);
    const carlos = playerNamed(view, 'Carlos').id;
    const dani = playerNamed(view, 'Dani').id;
    const changed = await request('PUT', `${id}/parejas/${pair.id}`, {
      playerIds: [carlos, dani],
    });
    assert.equal(changed.status, 200);
    view = changed.data as unknown as ViewData;
    const now = view.pairs.find((candidate) => candidate.id === pair.id);
    assert.equal(now && names(now), 'Carlos / Dani');
    // Both are Sub 13 now.
    assert.equal(now?.category, 'Sub 13');
    assert.ok(db);
    const events = await db.transaction((sql) =>
      sql.query<{ accion: string }>(
        "SELECT accion FROM eventos WHERE entidad = 'pareja' AND entidad_id = $1",
        [pair.id],
      ),
    );
    assert.deepEqual(
      events.map((event) => event.accion),
      ['integrante', 'integrante'],
    );
  });

  it('quitar la modalidad con parejas no se puede; separar y eliminar a un jugador sí', async () => {
    const withoutDoubles = await request('PUT', `${id}/configuracion`, {
      ...settings,
      modalities: ['Individual', 'Dobles mixtos'],
    });
    assert.equal(withoutDoubles.status, 409);
    assert.match(String(withoutDoubles.data.error), /se quedaría sin competencia/);

    // Separating a pair leaves its players registered.
    const pair = view.pairs.find((candidate) => names(candidate) === 'Carlos / Dani');
    assert.ok(pair);
    const separated = await request('DELETE', `${id}/parejas/${pair.id}`);
    assert.equal(separated.status, 200);
    view = separated.data as unknown as ViewData;
    assert.equal(view.players.length, 5);
    assert.equal(
      view.pairs.some((candidate) => candidate.id === pair.id),
      false,
    );

    // Removing a player in a pair (before its bracket) separates it: Ana stays, without Bea.
    const removed = await request('DELETE', `${id}/participantes/${playerNamed(view, 'Bea').id}`);
    assert.equal(removed.status, 200);
    view = removed.data as unknown as ViewData;
    assert.deepEqual(view.pairs.map(names), ['Ana / Carlos']);
  });
});

describe('Parejas desde las etiquetas ya guardadas', () => {
  const id = '/solo-individual';

  it('sin la modalidad, las etiquetas se guardan; al agregarla se forman las parejas', async () => {
    const individual = { ...settings, name: 'Solo individual', modalities: ['Individual'] };
    assert.equal((await request('POST', '', individual)).status, 201);
    const rows = [
      ['NOMBRE', 'LIGA', 'GENERO', 'IND', 'DB', 'CATEG'],
      ['Gina', 'URRAO', 'F', 'X', 'DF1', 'PREJUVENIL'],
      ['Hilda', 'URRAO', 'F', 'X', 'DF1', 'PREJUVENIL'],
      // Doubles only, and the tournament has no doubles: nothing to play.
      ['Irene', 'URRAO', 'F', '', 'DF2', 'PREJUVENIL'],
    ];
    const url = `${id}/participantes/importar`;
    const preview = await request('POST', url, { rows, dryRun: true });
    assert.equal(preview.data.skipped, 1);
    assert.deepEqual(preview.data.pairs, []);
    assert.deepEqual(preview.data.notices, [
      '3 jugadores tienen pareja de dobles (columna DB), pero el torneo no tiene esa modalidad: esas parejas no se forman.',
    ]);
    assert.equal((await request('POST', url, { rows })).status, 201);

    const updated = await request('PUT', `${id}/configuracion`, {
      ...individual,
      modalities: ['Individual', 'Dobles'],
    });
    assert.equal(updated.status, 200);
    const formed = await request('POST', `${id}/parejas/desde-etiquetas`);
    assert.equal(formed.status, 200);
    assert.equal(formed.data.formed, 1);
    assert.deepEqual(formed.data.warnings, []);
    assert.deepEqual((formed.data.view as ViewData).pairs.map(names), ['Gina / Hilda']);
  });
});

// «Todos contra todos» through the API: Individual plays one group with every player (more
// than 6 too, up to 20), whose table is the final ranking, each player at their place.
// Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestApp, testDatabase } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };

let api = '';
let auth = '';
let close: () => Promise<void> = () => Promise.resolve();

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([OWNER]);
  const database = await testDatabase();
  const app = await startTestApp(database);
  api = app.api;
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
  ranking: number | null;
}
interface GroupData {
  players: PlayerData[];
  matches: { players: [number, number] }[];
  qualifiers: (PlayerData | null)[];
}
interface CategoryData {
  name: string;
  groupStage: { groups: GroupData[]; knockoutSize: number; total: number } | null;
  knockout: unknown;
  ranking: { position: number; player: PlayerData; reached: string }[] | null;
  champion: PlayerData | null;
  finished: boolean;
}

const ID = '/liga-todos';
const STAGE = `${ID}/categorias/${encodeURIComponent('U11 · Mixto')}`;
const categoryOf = (data: Record<string, unknown>): CategoryData => {
  const found = (data.categories as CategoryData[]).find(
    (category) => category.name === 'U11 · Mixto',
  );
  assert.ok(found);
  return found;
};
const groupOf = (data: Record<string, unknown>): GroupData => {
  const group = categoryOf(data).groupStage?.groups.at(0);
  assert.ok(group);
  return group;
};

async function register(ranking: number) {
  const { status } = await request('POST', `${ID}/participantes`, {
    name: `Jugador ${String(ranking)}`,
    delegation: `Club ${String(ranking % 4)}`,
    ranking,
    category: 'U11',
  });
  assert.equal(status, 201);
}

describe('Todos contra todos', () => {
  it('crea el torneo con el formato y sortea un solo grupo con los 9 jugadores', async () => {
    const created = await request('POST', '', {
      name: 'Liga Todos',
      sport: 'Tenis de mesa',
      format: 'Todos contra todos',
      modalities: ['Individual'],
      categories: ['U11'],
      divisions: ['Mixto'],
      startDate: '2026-12-15',
      endDate: null,
      location: '',
      tables: 4,
      defaultGroupSize: 4,
      qualifiersPerGroup: 2,
      seeded: true,
      scoring: 'sets',
      setsPerMatch: 3,
      knockoutSetsPerMatch: 3,
      thirdPlaceMatch: false,
      pointsWin: 2,
      pointsLoss: 1,
      pointsWalkover: 0,
    });
    assert.equal(created.status, 201);
    for (let ranking = 1; ranking <= 9; ranking++) await register(ranking);

    // Whatever size is asked for: one group with everyone.
    const preview = await request('GET', `${STAGE}/grupos/vista-previa?tamano=4`);
    assert.equal(preview.status, 200);
    assert.equal(preview.data.groupCount, 1);
    assert.deepEqual(preview.data.sizes, [9]);

    const { status, data } = await request('POST', `${STAGE}/grupos/sorteo`, { groupSize: 4 });
    assert.equal(status, 200);
    const category = categoryOf(data);
    const stage = category.groupStage;
    assert.ok(stage);
    assert.equal(stage.groups.length, 1);
    assert.equal(stage.knockoutSize, 0);
    assert.equal(stage.total, 36);
    assert.equal(category.knockout, null);
    const group = groupOf(data);
    assert.equal(group.players.length, 9);
    assert.equal(group.players[0]?.name, 'Jugador 9', 'el mejor rankeado es el jugador 1');
    assert.deepEqual(group.qualifiers, []);
  });

  it('no hay llaves ni otro grupo', async () => {
    const knockout = await request('POST', `${STAGE}/llaves/sorteo`);
    assert.equal(knockout.status, 409);
    assert.match(String(knockout.data.error), /no tiene llaves/);
    const added = await request('POST', `${STAGE}/grupos`, { playerIds: [] });
    assert.equal(added.status, 409);
    assert.match(String(added.data.error), /un solo grupo/);
  });

  it('un inscrito después del sorteo entra editando el grupo (sin máximo)', async () => {
    await register(10);
    const { data } = await request('GET', ID);
    const ids = groupOf(data).players.map((player) => player.id);
    const late = (data.players as PlayerData[]).find((player) => player.name === 'Jugador 10');
    assert.ok(late);
    const edited = await request('PUT', `${STAGE}/grupos/0/jugadores`, {
      playerIds: [...ids, late.id],
    });
    assert.equal(edited.status, 200);
    assert.equal(groupOf(edited.data).players.length, 10);
    assert.equal(categoryOf(edited.data).groupStage?.total, 45);
    const tooFew = await request('PUT', `${STAGE}/grupos/0/jugadores`, {
      playerIds: ids.slice(0, 2),
    });
    assert.equal(tooFew.status, 400);
  });

  it('al terminar, la clasificación pone a cada jugador en su puesto', async () => {
    let { data } = await request('GET', ID);
    const group = groupOf(data);
    assert.equal(categoryOf(data).ranking, null);
    for (const [matchIndex, match] of group.matches.entries()) {
      const [a, b] = match.players.map((position) => group.players[position]?.ranking ?? 0);
      const winner = a > b ? 0 : 1; // the higher ranking wins
      const path = `${STAGE}/grupos/0/partidos/${String(matchIndex)}/marcador`;
      await request('PUT', path, { side: winner, value: 2 });
      ({ data } = await request('PUT', path, { side: winner === 0 ? 1 : 0, value: 0 }));
    }
    const category = categoryOf(data);
    assert.equal(category.finished, true);
    assert.equal(category.champion?.name, 'Jugador 10');
    assert.deepEqual(
      category.ranking?.map((entry) => [entry.position, entry.player.name, entry.reached]),
      [
        [1, 'Jugador 10', 'Campeón'],
        [2, 'Jugador 9', 'Subcampeón'],
        [3, 'Jugador 8', 'Tercer puesto'],
        [4, 'Jugador 7', '4.º puesto'],
        [5, 'Jugador 6', '5.º puesto'],
        [6, 'Jugador 5', '6.º puesto'],
        [7, 'Jugador 4', '7.º puesto'],
        [8, 'Jugador 3', '8.º puesto'],
        [9, 'Jugador 2', '9.º puesto'],
        [10, 'Jugador 1', '10.º puesto'],
      ],
    );
  });

  it('juegan hasta 20: con 21 no se sortea ni se edita el grupo', async () => {
    for (let ranking = 11; ranking <= 21; ranking++) await register(ranking);
    const draw = await request('POST', `${STAGE}/grupos/sorteo`, { groupSize: 4 });
    assert.equal(draw.status, 409);
    assert.match(String(draw.data.error), /hasta 20 jugadores y en esta categoría hay 21/);
    const { data } = await request('GET', ID);
    const all = (data.players as PlayerData[]).map((player) => player.id);
    assert.equal(all.length, 21);
    const edited = await request('PUT', `${STAGE}/grupos/0/jugadores`, { playerIds: all });
    assert.equal(edited.status, 400);
    assert.match(String(edited.data.error), /entre 3 y 20 jugadores/);
    const twenty = await request('PUT', `${STAGE}/grupos/0/jugadores`, {
      playerIds: all.slice(0, 20),
    });
    assert.equal(twenty.status, 200);
    assert.equal(groupOf(twenty.data).players.length, 20);
  });
});

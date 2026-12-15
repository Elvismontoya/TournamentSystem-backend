// «Grupos sucesivos» through the API: Individual plays rounds of groups (the 1st and 2nd of
// each group go on) until a single final group, kept in the database between requests.
// Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Database } from '../src/db/database.ts';
import { startTestApp, testDatabase } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };

let api = '';
let auth = '';
let db: Database | undefined;
let close: () => Promise<void> = () => Promise.resolve();

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([OWNER]);
  const database = await testDatabase();
  db = database;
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
  name: string;
  round: number;
  players: PlayerData[];
  matches: { players: [number, number]; summary: { finished: boolean } }[];
  qualifiers: (PlayerData | null)[];
}
interface CategoryData {
  name: string;
  groupStage: { groups: GroupData[]; knockoutSize: number } | null;
  groupRounds: {
    rounds: { number: number; name: string; first: number; count: number; final: boolean }[];
    next: { number: number; players: number; groupCount: number; final: boolean } | null;
    canDeleteLast: boolean;
  } | null;
  knockout: unknown;
  ranking: { position: number; until?: number; player: PlayerData; reached: string }[] | null;
  champion: PlayerData | null;
  finished: boolean;
}

const ID = '/copa-rondas';
const STAGE = `${ID}/categorias/${encodeURIComponent('U11 · Mixto')}`;
const categoryOf = (data: Record<string, unknown>): CategoryData => {
  const found = (data.categories as CategoryData[]).find(
    (category) => category.name === 'U11 · Mixto',
  );
  assert.ok(found);
  return found;
};
const repeat = <T>(count: number, value: T): T[] => Array.from({ length: count }, () => value);
const groupsOf = (data: Record<string, unknown>): GroupData[] =>
  categoryOf(data).groupStage?.groups ?? [];

/** Plays every match of the groups from `first` on: the better ranking wins 2-0. */
async function playFrom(first: number): Promise<Record<string, unknown>> {
  let { data } = await request('GET', ID);
  const groups = groupsOf(data);
  for (const [groupIndex, group] of groups.entries()) {
    if (groupIndex < first) continue;
    for (const [matchIndex, match] of group.matches.entries()) {
      const [a, b] = match.players.map((position) => group.players[position]?.ranking ?? 0);
      const winner = a < b ? 0 : 1;
      const path = `${STAGE}/grupos/${String(groupIndex)}/partidos/${String(matchIndex)}/marcador`;
      await request('PUT', path, { side: winner, value: 2 });
      ({ data } = await request('PUT', path, { side: winner === 0 ? 1 : 0, value: 0 }));
    }
  }
  return data;
}

/** Match number of each group match in the database ("group-match" → Match ID). */
async function matchNumbers(): Promise<Map<string, number>> {
  assert.ok(db);
  const rows = await db.transaction((sql) =>
    sql.query<{ grupo: number; posicion: number; numero: number }>(
      `SELECT g.numero AS grupo, p.posicion, p.numero
       FROM partidos p
       JOIN grupos g ON g.id = p.grupo_id
       JOIN competencias c ON c.id = p.competencia_id
       JOIN torneos t ON t.id = c.torneo_id
       WHERE t.slug = 'copa-rondas' AND p.fase = 'grupo'`,
    ),
  );
  return new Map(rows.map((row) => [`${String(row.grupo)}-${String(row.posicion)}`, row.numero]));
}

describe('Grupos sucesivos', () => {
  it('crea el torneo con el formato y sortea la 1.ª ronda', async () => {
    const created = await request('POST', '', {
      name: 'Copa Rondas',
      sport: 'Tenis de mesa',
      format: 'Grupos sucesivos',
      modalities: ['Individual'],
      categories: ['U11'],
      divisions: ['Mixto'],
      startDate: '2026-12-12',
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
    for (let ranking = 1; ranking <= 12; ranking++) {
      await request('POST', `${ID}/participantes`, {
        name: `Jugador ${String(ranking)}`,
        delegation: `Club ${String(ranking % 5)}`,
        ranking,
        category: 'U11',
      });
    }
    const { data } = await request('POST', `${STAGE}/grupos/sorteo`, { groupSize: 4 });
    const category = categoryOf(data);
    assert.equal(groupsOf(data).length, 3);
    assert.ok(groupsOf(data).every((group) => group.round === 1));
    assert.equal(category.groupStage?.knockoutSize, 0);
    assert.deepEqual(category.groupRounds, {
      rounds: [{ number: 1, name: '1.ª ronda', first: 0, count: 3, final: false }],
      next: null,
      canDeleteLast: false,
    });
    assert.equal((data.settings as { formatLocked: boolean }).formatLocked, true);
  });

  it('no hay llaves ni siguiente ronda mientras la ronda no termina', async () => {
    const early = await request('POST', `${STAGE}/grupos/siguiente-ronda`);
    assert.equal(early.status, 409);
    assert.match(String(early.data.error), /1\.ª ronda aún no termina/);
    const knockout = await request('POST', `${STAGE}/llaves/sorteo`);
    assert.equal(knockout.status, 409);
    assert.match(String(knockout.data.error), /no tiene llaves/);
    const removeFirst = await request('DELETE', `${STAGE}/grupos/siguiente-ronda`);
    assert.equal(removeFirst.status, 409);
  });

  it('el sorteo se borra sin resultados y libera el formato', async () => {
    const deleted = await request('DELETE', `${STAGE}/grupos/sorteo`);
    assert.equal(deleted.status, 200);
    assert.equal(categoryOf(deleted.data).groupStage, null);
    assert.equal(categoryOf(deleted.data).groupRounds, null);
    assert.equal((deleted.data.settings as { formatLocked: boolean }).formatLocked, false);
    const { data } = await request('POST', `${STAGE}/grupos/sorteo`, { groupSize: 4 });
    assert.equal(groupsOf(data).length, 3);
  });

  it('el formato no se cambia con el individual sorteado', async () => {
    const { data } = await request('GET', ID);
    const settings = data.settings as Record<string, unknown>;
    const changed = await request('PUT', `${ID}/configuracion`, {
      ...settings,
      name: data.name,
      format: 'Grupos + eliminación',
    });
    assert.equal(changed.status, 409);
    assert.match(String(changed.data.error), /formato del torneo no se puede cambiar/);
  });

  it('el 1.º y el 2.º de cada grupo pasan a la 2.ª ronda, sin repetir grupo', async () => {
    const played = await playFrom(0);
    const before = groupsOf(played);
    assert.deepEqual(categoryOf(played).groupRounds?.next, {
      number: 2,
      name: '2.ª ronda',
      players: 6,
      groupCount: 2,
      final: false,
    });
    const numbers = await matchNumbers();
    assert.equal(numbers.size, 18);

    const { status, data } = await request('POST', `${STAGE}/grupos/siguiente-ronda`);
    assert.equal(status, 200);
    const groups = groupsOf(data);
    assert.equal(groups.length, 5);
    const second = groups.slice(3);
    assert.deepEqual(
      second.map((group) => [group.name, group.round, group.players.length]),
      [
        ['4', 2, 3],
        ['5', 2, 3],
      ],
    );
    const origin = new Map(
      before.flatMap((group, index) => group.players.map((player) => [player.id, index])),
    );
    const qualified = before.flatMap((group) => group.qualifiers.map((player) => player?.id));
    for (const group of second) {
      const origins = group.players.map((player) => origin.get(player.id));
      assert.equal(new Set(origins).size, origins.length, 'dos del mismo grupo');
      for (const player of group.players) assert.ok(qualified.includes(player.id));
    }
    // The 1st round's matches keep their Match IDs; the 2nd round's follow them.
    const after = await matchNumbers();
    for (const [key, number] of numbers) assert.equal(after.get(key), number);
    assert.deepEqual(
      [...after.values()].sort((a, b) => a - b),
      Array.from({ length: 24 }, (_, index) => index + 1),
    );
    assert.equal(categoryOf(data).groupRounds?.canDeleteLast, true);
  });

  it('la 1.ª ronda queda cerrada y en la 2.ª solo se cambian de grupo sus jugadores', async () => {
    const locked = await request('PUT', `${STAGE}/grupos/0/partidos/0/marcador`, {
      side: 0,
      value: 1,
    });
    assert.equal(locked.status, 409);
    assert.match(String(locked.data.error), /2\.ª ronda ya está sorteada/);

    const { data } = await request('GET', ID);
    const groups = groupsOf(data);
    const [fourth, fifth] = [groups[3], groups[4]];
    const ids = (players: PlayerData[]) => players.map((player) => player.id);
    const known = new Set(groups.slice(3).flatMap((group) => ids(group.players)));
    const out = groups
      .slice(0, 3)
      .flatMap((group) => group.players)
      .find((player) => !known.has(player.id));
    assert.ok(out);
    const foreign = await request('PUT', `${STAGE}/grupos/3/jugadores`, {
      playerIds: [...ids(fourth.players).slice(0, 2), out.id],
    });
    assert.equal(foreign.status, 400);
    assert.match(String(foreign.data.error), /solo pueden cambiar de grupo/);

    // Trading two players between the 2nd round's groups is fine.
    const swapped = await request('PUT', `${STAGE}/grupos/3/jugadores`, {
      playerIds: [...ids(fourth.players).slice(0, 2), ids(fifth.players)[2]],
    });
    assert.equal(swapped.status, 200);
    const after = groupsOf(swapped.data);
    assert.equal(after.length, 5);
    assert.deepEqual(after.slice(0, 3), groups.slice(0, 3));
  });

  it('la última ronda sin resultados se puede borrar y sortear de nuevo', async () => {
    const removed = await request('DELETE', `${STAGE}/grupos/siguiente-ronda`);
    assert.equal(removed.status, 200);
    assert.equal(groupsOf(removed.data).length, 3);
    assert.equal((await matchNumbers()).size, 18);
    const again = await request('POST', `${STAGE}/grupos/siguiente-ronda`);
    assert.equal(groupsOf(again.data).length, 5);
  });

  it('con 4 clasificados se juega el grupo final y queda la clasificación con dos bronces', async () => {
    const played = await playFrom(3);
    assert.deepEqual(categoryOf(played).groupRounds?.next, {
      number: 3,
      name: '3.ª ronda',
      players: 4,
      groupCount: 1,
      final: true,
    });
    const withResults = await request('DELETE', `${STAGE}/grupos/siguiente-ronda`);
    assert.equal(withResults.status, 409);

    const { data } = await request('POST', `${STAGE}/grupos/siguiente-ronda`);
    const groups = groupsOf(data);
    assert.equal(groups.length, 6);
    assert.equal(groups[5]?.round, 3);
    assert.equal(groups[5]?.players.length, 4);
    assert.deepEqual(groups[5]?.qualifiers, []);
    assert.equal(categoryOf(data).groupRounds?.rounds.at(-1)?.final, true);
    const again = await request('POST', `${STAGE}/grupos/siguiente-ronda`);
    assert.equal(again.status, 409);
    assert.equal(categoryOf(data).finished, false);

    const done = categoryOf(await playFrom(5));
    assert.equal(done.finished, true);
    assert.equal(done.knockout, null);
    assert.equal(done.champion?.name, 'Jugador 1');
    const ranking = done.ranking ?? [];
    // The better ranking always wins: the 1st round knocks out 7-12 (each group has one of
    // 1-3, one of 4-6…); the final group has 1, 2, 3 and one of 4-6.
    assert.deepEqual(
      ranking.map((entry) => [entry.position, entry.until ?? null]),
      [[1, null], [2, null], [3, null], [3, null], [5, 6], [5, 6], ...repeat(6, [7, 12])],
    );
    const names = ranking.map((entry) => entry.player.name);
    assert.deepEqual(names.slice(0, 3), ['Jugador 1', 'Jugador 2', 'Jugador 3']);
    assert.deepEqual(names.slice(3, 6).toSorted(), ['Jugador 4', 'Jugador 5', 'Jugador 6']);
    assert.deepEqual(names.slice(6).toSorted(), [
      'Jugador 10',
      'Jugador 11',
      'Jugador 12',
      'Jugador 7',
      'Jugador 8',
      'Jugador 9',
    ]);
    assert.deepEqual(
      ranking.slice(4).map((entry) => entry.reached),
      [
        ...repeat(2, '2.ª ronda (3.º de grupo)'),
        ...repeat(3, '1.ª ronda (3.º de grupo)'),
        ...repeat(3, '1.ª ronda (4.º de grupo)'),
      ],
    );
    assert.deepEqual(
      [...(await matchNumbers()).values()].sort((a, b) => a - b),
      Array.from({ length: 30 }, (_, index) => index + 1),
    );
  });
});

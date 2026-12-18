// Pairs of doubles and mixed doubles through the API: formed by the leagues' registration
// files or by hand, changed and separated; and their bracket, drawn straight
// (no groups). Run with: npm test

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
  modalities: { individual: boolean };
}
interface PairData {
  id: string;
  modality: string;
  category: string;
  members: PlayerData[];
}
interface ViewData {
  players: PlayerData[];
  pairs: PairData[];
  categories: {
    name: string;
    registered: number;
    finished: boolean;
    champion: PairData | null;
    ranking: { position: number; player: PairData; reached: string }[] | null;
  }[];
}

const settings = {
  name: 'Nacional de dobles',
  sport: 'Tenis de mesa',
  format: 'Grupos + eliminación',
  modalities: ['Individual', 'Dobles', 'Dobles mixtos'],
  categories: ['U13', 'U15'],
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
/** A player of a registration file (its number `ref`) and a row of a modality sheet. */
const sheetPlayer = (
  ref: number,
  name: string,
  league: string,
  gender: string,
  category: string,
  ranking: number | null = null,
) => ({ ref, row: ref + 1, document: null, name, league, code: null, gender, ranking, category });
const entry = (competition: string, ...refs: number[]) => ({
  competition,
  refs,
  where: competition,
});

describe('Parejas de dobles y mixtos', () => {
  const id = '/nacional-de-dobles';
  let view: ViewData;

  it('la planilla de la liga forma las parejas de cada categoría', async () => {
    assert.equal((await request('POST', '', settings)).status, 201);
    const file = {
      name: 'jerico.xlsx',
      players: [
        sheetPlayer(1, 'Ana', 'JERICÓ', 'F', 'U13'),
        sheetPlayer(2, 'Bea', 'Jericó', 'F', 'U13'),
        sheetPlayer(3, 'Carlos', 'JERICÓ', 'M', 'U13'),
        sheetPlayer(4, 'Dani', 'JERICÓ', 'M', 'U13'),
      ],
      entries: [
        entry('U13 · Femenino', 1),
        entry('U13 · Masculino', 3),
        entry('U13 · Masculino', 4),
        // Bea plays only doubles: registered, without individual.
        entry('Dobles · U13 · Femenino', 1, 2),
        entry('Mixtos · U13', 1, 3),
      ],
    };
    const url = `${id}/participantes/planilla`;
    const preview = await request('POST', url, { files: [file], dryRun: true });
    assert.deepEqual(preview.data.errors, []);
    assert.equal(preview.data.pairs, 2);

    const imported = await request('POST', url, { files: [file] });
    assert.equal(imported.status, 201);
    // Elías plays nothing yet: registered by hand.
    const elias = await request('POST', `${id}/participantes`, {
      name: 'Elías',
      delegation: 'JERICÓ',
      ranking: null,
      gender: 'M',
      category: 'U15',
      individual: false,
    });
    assert.equal(elias.status, 201);
    view = elias.data.view as ViewData;
    assert.deepEqual(view.pairs.map(names), ['Ana / Bea', 'Ana / Carlos']);
    assert.equal(playerNamed(view, 'Bea').modalities.individual, false);
    // Each pair is one participant of its own.
    assert.equal(registered(view, 'U13 · Femenino'), 1);
    assert.equal(registered(view, 'Dobles · U13 · Femenino'), 1);
    assert.equal(registered(view, 'Mixtos · U13'), 1);
    assert.equal(registered(view, 'Dobles · U15 · Masculino'), 0);

    // The same file again: those pairs exist, nothing new.
    const again = await request('POST', url, { files: [file], dryRun: true });
    assert.equal(again.data.pairs, 0);
    assert.equal(again.data.existing, 5);
  });

  it('una sola pareja en su competencia es la campeona, sin llave', async () => {
    const competition = (key: string) => {
      const found = view.categories.find((candidate) => candidate.name === key);
      assert.ok(found, `no hay competencia ${key}`);
      return found;
    };
    const mixed = competition('Mixtos · U13');
    assert.equal(mixed.finished, true);
    assert.equal(mixed.champion && names(mixed.champion), 'Ana / Carlos');
    assert.deepEqual(
      mixed.ranking?.map((entry) => [entry.position, names(entry.player), entry.reached]),
      [[1, 'Ana / Carlos', 'Campeón']],
    );
    // Nobody: not over, no champion.
    const empty = competition('Dobles · U15 · Masculino');
    assert.equal(empty.finished, false);
    assert.equal(empty.champion, null);

    // A second pair takes the title away: now there is a bracket to play.
    const pair = await request('POST', `${id}/parejas`, {
      modality: 'Dobles mixtos',
      playerIds: [playerNamed(view, 'Bea').id, playerNamed(view, 'Dani').id],
    });
    assert.equal(pair.status, 201);
    const two = (pair.data.view as ViewData).categories.find(
      (candidate) => candidate.name === 'Mixtos · U13',
    );
    assert.ok(two);
    assert.equal(two.finished, false);
    assert.equal(two.champion, null);
    const added = pair.data.added as PairData;
    assert.equal((await request('DELETE', `${id}/parejas/${added.id}`)).status, 200);
  });

  it('a mano: por defecto la categoría mayor, o la elegida; una sola pareja por modalidad y categoría', async () => {
    const dani = playerNamed(view, 'Dani').id;
    const elias = playerNamed(view, 'Elías').id;
    const ana = playerNamed(view, 'Ana').id;
    const carlos = playerNamed(view, 'Carlos').id;
    const url = `${id}/parejas`;

    const created = await request('POST', url, { modality: 'Dobles', playerIds: [dani, elias] });
    assert.equal(created.status, 201);
    const added = created.data.added as PairData;
    assert.equal(added.category, 'U15');
    view = created.data.view as ViewData;
    assert.equal(registered(view, 'Dobles · U15 · Masculino'), 1);

    // The category can be chosen by hand: an older one, never a younger one.
    const bea = playerNamed(view, 'Bea').id;
    const down = await request('POST', url, {
      modality: 'Dobles mixtos',
      playerIds: [bea, elias],
      category: 'U13',
    });
    assert.equal(down.status, 400);
    assert.match(String(down.data.error), /Elías es U15: la pareja no puede jugar U13/);
    const outside = await request('POST', url, {
      modality: 'Dobles mixtos',
      playerIds: [bea, dani],
      category: 'Mayores',
    });
    assert.equal(outside.status, 400);
    const up = await request('POST', url, {
      modality: 'Dobles mixtos',
      playerIds: [bea, dani],
      category: 'U15',
    });
    assert.equal(up.status, 201);
    assert.equal((up.data.added as PairData).category, 'U15');
    view = up.data.view as ViewData;
    assert.equal(registered(view, 'Mixtos · U15'), 1);

    // Already in a doubles pair of that category.
    const twice = await request('POST', url, {
      modality: 'Dobles',
      playerIds: [dani, carlos],
      category: 'U15',
    });
    assert.equal(twice.status, 409);
    assert.match(String(twice.data.error), /Dani ya juega dobles U15 con Elías/);
    // Another category, with another partner: one pair per modality and category.
    const other = await request('POST', url, { modality: 'Dobles', playerIds: [dani, carlos] });
    assert.equal(other.status, 201);
    assert.equal((other.data.added as PairData).category, 'U13');
    view = other.data.view as ViewData;
    assert.equal(registered(view, 'Dobles · U13 · Masculino'), 1);
    assert.equal(registered(view, 'Dobles · U15 · Masculino'), 1);
    // In U13 Dani already has a partner now.
    const third = await request('POST', url, {
      modality: 'Dobles',
      playerIds: [dani, carlos],
      category: 'U13',
    });
    assert.equal(third.status, 409);
    assert.match(String(third.data.error), /Dani ya juega dobles U13 con Carlos/);
    const removed = await request('DELETE', `${url}/${(other.data.added as PairData).id}`);
    assert.equal(removed.status, 200);
    view = removed.data as unknown as ViewData;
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

  it('cambiar un integrante mantiene la categoría (se cambia a mano) y queda en la auditoría', async () => {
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
    // Both are U13 now, but the pair keeps playing U15 until it is changed by hand.
    assert.equal(now?.category, 'U15');
    const moved = await request('PUT', `${id}/parejas/${pair.id}`, {
      playerIds: [carlos, dani],
      category: 'U13',
    });
    assert.equal(moved.status, 200);
    view = moved.data as unknown as ViewData;
    assert.equal(view.pairs.find((candidate) => candidate.id === pair.id)?.category, 'U13');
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

describe('Llave de dobles (sin grupos)', () => {
  const id = '/llave-de-dobles';
  const stage = `${id}/categorias/${encodeURIComponent('Dobles · Mayores · Masculino')}`;
  interface Slot {
    kind: string;
    id?: string;
  }
  interface Entrant {
    kind: string;
    player?: PairData;
  }
  interface CompetitionData {
    name: string;
    seedIds: string[];
    withoutBracket: PairData[];
    knockout: {
      size: number;
      slots: Slot[];
      rounds: { entrants: Entrant[]; playable: boolean }[][];
      champion: PairData | null;
    } | null;
  }
  const doubles = (data: Record<string, unknown>) => {
    const found = (data.categories as CompetitionData[]).find(
      (competition) => competition.name === 'Dobles · Mayores · Masculino',
    );
    assert.ok(found);
    return found;
  };
  const pairWith = (data: Record<string, unknown>, name: string) => {
    const found = (data.pairs as PairData[]).find((pair) =>
      pair.members.some((member) => member.name === name),
    );
    assert.ok(found, `${name} no tiene pareja`);
    return found;
  };
  let data: Record<string, unknown> = {};

  it('las parejas van directo a la llave: siembra por la suma, bye para la mejor', async () => {
    const created = await request('POST', '', {
      ...settings,
      name: 'Llave de dobles',
      modalities: ['Dobles'],
      categories: ['Mayores'],
      divisions: ['Masculino'],
      scoring: 'sets',
    });
    assert.equal(created.status, 201);
    const competition = 'Dobles · Mayores · Masculino';
    const leagues = ['ANDES', 'ANDES', 'BELLO', 'BELLO', 'CALDAS', 'CALDAS'];
    const players = ['Uno', 'Dos', 'Tres', 'Cuatro', 'Cinco', 'Seis'];
    const rankings = [500, 400, 300, 200, 100, 50];
    const file = {
      name: 'dobles.xlsx',
      players: players.map((name, index) =>
        sheetPlayer(index + 1, name, leagues[index] ?? '', 'M', 'Mayores', rankings[index]),
      ),
      entries: [entry(competition, 1, 2), entry(competition, 3, 4), entry(competition, 5, 6)],
    };
    const imported = await request('POST', `${id}/participantes/planilla`, { files: [file] });
    assert.equal(imported.status, 201);
    // Without a partner: registered by hand.
    for (const [name, league, ranking] of [
      ['Suplente', 'CALDAS', 10],
      ['Libre', 'DABEIBA', 0],
      ['Otro', 'ENVIGADO', 0],
    ] as const) {
      const added = await request('POST', `${id}/participantes`, {
        name,
        delegation: league,
        ranking,
        gender: 'M',
        category: 'Mayores',
        individual: false,
      });
      assert.equal(added.status, 201);
      data = added.data.view as Record<string, unknown>;
    }
    assert.equal((data.pairs as PairData[]).length, 3);

    const groups = await request('POST', `${stage}/grupos/sorteo`, { groupSize: 3 });
    assert.equal(groups.status, 409);
    assert.match(String(groups.data.error), /no hay grupos/);

    const drawn = await request('POST', `${stage}/llaves/sorteo`);
    assert.equal(drawn.status, 200);
    data = drawn.data;
    const { knockout, seedIds } = doubles(data);
    const andes = pairWith(data, 'Uno').id;
    assert.ok(knockout);
    assert.equal(knockout.size, 4);
    // ANDES (900) on top with the bye; BELLO (500) at the bottom; CALDAS (150) in between.
    assert.deepEqual(
      knockout.slots.map((slot) => slot.kind),
      ['entry', 'bye', 'entry', 'entry'],
    );
    assert.equal(knockout.slots[0]?.id, andes);
    assert.equal(seedIds[0], andes);
    assert.equal(seedIds.length, 2);
  });

  it('se programa por rondas de su llave (sin grupos), con su código', async () => {
    const competition = 'Dobles · Mayores · Masculino';
    const program = (cells: Record<string, unknown>) => ({
      program: {
        days: [
          {
            id: 'd1',
            date: '2026-12-05',
            rows: [{ id: 'r1', start: '08:00', end: '08:30', pause: null, cells }],
          },
        ],
      },
      code: 'dm',
    });
    const grid = `${stage}/programacion/grilla`;
    const semis = await request(
      'PUT',
      grid,
      program({ '1': { kind: 'round', competition, players: 4 } }),
    );
    assert.equal(semis.status, 200);
    assert.deepEqual(semis.data.eventCodes, { [competition]: 'DM' });
    // The semifinal that is played (the other one is a bye) takes the cell's time and table.
    const played = doubles(semis.data).knockout?.rounds[0]?.find((match) => match.playable) as
      { schedule?: { time: string; table: number } } | undefined;
    assert.ok(played?.schedule);
    assert.equal(played.schedule.time, '08:00');
    assert.equal(played.schedule.table, 1);
    // The bracket is of 4: no round of 8; and no groups to place.
    for (const cell of [
      { kind: 'round', competition, players: 8 },
      { kind: 'group', competition, groupIndex: 0 },
    ]) {
      assert.equal((await request('PUT', grid, program({ '1': cell }))).status, 400);
    }
    // Back to an empty grid, as the next tests expect.
    assert.equal((await request('PUT', grid, { program: { days: [] }, code: null })).status, 200);
  });

  it('una pareja armada después del sorteo queda fuera hasta ocupar un bye', async () => {
    const libre = playerNamed(data as unknown as ViewData, 'Libre').id;
    const otro = playerNamed(data as unknown as ViewData, 'Otro').id;
    const created = await request('POST', `${id}/parejas`, {
      modality: 'Dobles',
      playerIds: [libre, otro],
    });
    assert.equal(created.status, 201);
    const late = (created.data.added as PairData).id;
    assert.deepEqual(
      doubles(created.data.view as Record<string, unknown>).withoutBracket.map((pair) => pair.id),
      [late],
    );
    const slot = { kind: 'entry', id: late };
    // Seed 1's place can't be taken; the bye's can.
    assert.equal((await request('PUT', `${stage}/llaves/posiciones/1`, { slot })).status, 409);
    assert.equal((await request('PUT', `${stage}/llaves/posiciones/3`, { slot })).status, 409);
    const placed = await request('PUT', `${stage}/llaves/posiciones/2`, { slot });
    assert.equal(placed.status, 200);
    data = placed.data;
    assert.deepEqual(doubles(data).withoutBracket, []);
    assert.equal(doubles(data).knockout?.slots[1]?.id, late);
  });

  it('en la llave: se cambia un integrante, no se separa sin borrar el sorteo', async () => {
    const caldas = (data.pairs as PairData[]).find((pair) =>
      pair.members.some((member) => member.name === 'Cinco'),
    );
    assert.ok(caldas);
    const separated = await request('DELETE', `${id}/parejas/${caldas.id}`);
    assert.equal(separated.status, 409);
    assert.match(String(separated.data.error), /borra el sorteo de la llave/);

    const suplente = playerNamed(data as unknown as ViewData, 'Suplente').id;
    const cinco = playerNamed(data as unknown as ViewData, 'Cinco').id;
    const replaced = await request('PUT', `${id}/parejas/${caldas.id}`, {
      playerIds: [cinco, suplente],
    });
    assert.equal(replaced.status, 200);
    // Seis is out of the pair now: he can be removed.
    const removed = await request(
      'DELETE',
      `${id}/participantes/${playerNamed(data as unknown as ViewData, 'Seis').id}`,
    );
    assert.equal(removed.status, 200);
    // Cinco is in a pair in the bracket: replace him first.
    const blocked = await request('DELETE', `${id}/participantes/${cinco}`);
    assert.equal(blocked.status, 409);
  });

  it('se juega hasta la campeona; con resultados no se borra el sorteo', async () => {
    // Drawn again from scratch: 4 pairs, no byes.
    assert.equal((await request('DELETE', `${stage}/llaves/sorteo`)).status, 200);
    const drawn = await request('POST', `${stage}/llaves/sorteo`);
    assert.equal(drawn.status, 200);
    assert.deepEqual(
      doubles(drawn.data).knockout?.slots.map((slot) => slot.kind),
      ['entry', 'entry', 'entry', 'entry'],
    );
    const score = async (round: number, match: number) => {
      const url = `${stage}/llaves/rondas/${String(round)}/partidos/${String(match)}/marcador`;
      assert.equal((await request('PUT', url, { side: 0, value: 3 })).status, 200);
      return request('PUT', url, { side: 1, value: 1 });
    };
    await score(0, 0);
    await score(0, 1);
    const final = await score(1, 0);
    const champion = doubles(final.data).knockout?.champion;
    const top = doubles(drawn.data).knockout?.slots[0]?.id;
    assert.equal(champion?.id, top);

    // Read again from the database: same champion.
    const again = await request('GET', id);
    assert.equal(doubles(again.data).knockout?.champion?.id, top);
    assert.equal((await request('DELETE', `${stage}/llaves/sorteo`)).status, 409);
  });
});

// Transmisión through the API: a table's scoreboard, its matches one after another (from the
// tournament or by hand), serve, points, cards, undo, the encounter's score, the public code
// and its stream of changes; a tournament's match writes its result. Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { colombiaToday, refereeLinksClosedAfter } from '../src/services/live.service.ts';
import { startTestApp, testDatabase } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };
const OTHER = { name: 'Beto', email: 'beto@club.test', password: 'clave-de-beto' };

let api = '';
let auth = '';
let otherAuth = '';
let slug = '';
let close: () => Promise<void> = () => Promise.resolve();

async function login(account: typeof OWNER): Promise<string> {
  const response = await fetch(`${api}/sesion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account),
  });
  return `Bearer ${((await response.json()) as { token: string }).token}`;
}

async function call(method: string, path: string, data?: unknown, as = auth) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: as },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  return { status: response.status, data: (await response.json()) as Record<string, unknown> };
}

interface Board {
  table: number;
  code: string;
  refereeCode: string | null;
  tournament: string;
  loaded: string[];
  current: {
    order: number;
    players: [string[], string[]];
    delegations: [string, string] | null;
    teams: [string, string] | null;
    encounterScore: [number, number] | null;
    rules: { bestOf: number; doubles: boolean };
    state: {
      points: [number, number];
      setsWon: [number, number];
      sets: [number, number][];
      setOver: 0 | 1 | null;
      finished: boolean;
      winner: 0 | 1 | null;
      cards: [string[], string[]];
      server: { side: number; player: number } | null;
    };
    timeouts: [string | null, string | null];
    setOverAt: string | null;
    canUndo: boolean;
  } | null;
}

const board = (data: Record<string, unknown>) => data as unknown as Board;
const mesa = (table: number) => `/transmision/${slug}/mesas/${String(table)}`;

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([OWNER, OTHER]);
  const database = await testDatabase();
  const app = await startTestApp(database);
  api = app.api;
  close = async () => {
    await app.stop();
    await database.close();
  };
  auth = await login(OWNER);
  otherAuth = await login(OTHER);
  const created = await call('POST', '/torneos', {
    name: 'Abierto en vivo',
    sport: 'Tenis de mesa',
    format: 'Grupos + eliminación',
    modalities: ['Individual'],
    categories: ['U15'],
    divisions: ['Masculino'],
    // Far ahead: the referee links stop working once the last day is over.
    startDate: '2099-12-20',
    endDate: null,
    location: '',
    tables: 4,
    defaultGroupSize: 3,
    qualifiersPerGroup: 1,
    seeded: false,
    scoring: 'points',
    setsPerMatch: 3,
    gamePoints: 11,
    winMargin: 2,
    knockoutSetsPerMatch: 5,
    thirdPlaceMatch: true,
    pointsWin: 2,
    pointsLoss: 1,
    pointsWalkover: 0,
  });
  assert.equal(created.status, 201);
  slug = String(created.data.id);
});
after(async () => {
  await close();
});

describe('Transmisión: marcador de una mesa', () => {
  it('solo el organizador del torneo, y solo sus mesas', async () => {
    assert.equal((await call('GET', `/transmision/${slug}`, undefined, '')).status, 401);
    assert.equal((await call('GET', `/transmision/${slug}`, undefined, otherAuth)).status, 404);
    assert.equal((await call('PUT', mesa(5))).status, 400);
    const empty = await call('GET', `/transmision/${slug}`);
    assert.equal(empty.status, 200);
    assert.deepEqual(empty.data.boards, []);
    assert.equal(empty.data.tables, 4);
  });

  it('abre la mesa con su código público, sin partido', async () => {
    const opened = await call('PUT', mesa(1));
    assert.equal(opened.status, 200);
    const view = board(opened.data);
    assert.equal(view.table, 1);
    assert.match(view.code, /^[A-Za-z0-9_-]{16}$/);
    assert.equal(view.current, null);
    // Opening it again keeps the same code.
    assert.equal(board((await call('PUT', mesa(1))).data).code, view.code);
    // Nothing to score yet.
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'point', side: 0 })).status,
      409,
    );
  });

  it('carga un partido con los sets de la fase y lo lleva punto a punto', async () => {
    const loaded = await call('POST', `${mesa(1)}/partidos`, {
      reference: 'U15 · Masculino|g0|m0',
      competition: 'U15 · Masculino',
      phase: 'Grupo 1',
      players: [['Juan Pérez'], ['Luis Gómez']],
      stage: 'llaves',
    });
    assert.equal(loaded.status, 200);
    let view = board(loaded.data);
    assert.equal(view.current?.rules.bestOf, 5);
    assert.deepEqual(view.loaded, ['U15 · Masculino|g0|m0']);
    // Points only once the serve is picked.
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'point', side: 0 })).status,
      409,
    );
    view = board((await call('PUT', `${mesa(1)}/partido/saque`, { side: 1 })).data);
    assert.deepEqual(view.current?.state.server, { side: 1, player: 0 });
    for (const side of [0, 0, 1]) {
      view = board(
        (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'point', side })).data,
      );
    }
    assert.deepEqual(view.current?.state.points, [2, 1]);
    // The serve can't change once points are played.
    assert.equal((await call('PUT', `${mesa(1)}/partido/saque`, { side: 0 })).status, 409);
    // Undo takes the last point away.
    view = board((await call('DELETE', `${mesa(1)}/partido/eventos/ultimo`)).data);
    assert.deepEqual(view.current?.state.points, [2, 0]);
  });

  it('el set ganado queda en el marcador hasta «Siguiente set»', async () => {
    const nextSet = () => call('POST', `${mesa(1)}/partido/siguiente-set`);
    // Nothing to close while the set is played.
    assert.equal((await nextSet()).status, 409);
    let view = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'adjust', points: [11, 3] })).data,
    );
    assert.equal(view.current?.state.setOver, 0);
    assert.deepEqual(view.current.state.points, [11, 3]);
    assert.deepEqual(view.current.state.setsWon, [0, 0]);
    // When it was won: the referee's page starts the next set by itself after the break.
    assert.equal(typeof view.current.setOverAt, 'string');
    // No points until the next set starts.
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'point', side: 1 })).status,
      409,
    );
    const next = await nextSet();
    assert.equal(next.status, 200);
    view = board(next.data);
    assert.equal(view.current?.state.setOver, null);
    assert.deepEqual(view.current.state.sets, [[11, 3]]);
    assert.deepEqual(view.current.state.setsWon, [1, 0]);
    assert.deepEqual(view.current.state.points, [0, 0]);
    assert.equal(view.current.setOverAt, null);
    assert.equal((await nextSet()).status, 409);
    // Started by itself when another device already did it: nothing changes, no error.
    const late = await call('POST', `${mesa(1)}/partido/siguiente-set`, { auto: true });
    assert.equal(late.status, 200);
    assert.deepEqual(board(late.data).current?.state.setsWon, [1, 0]);
    // Undo puts the set back as it ended; and it closes again.
    view = board((await call('DELETE', `${mesa(1)}/partido/eventos/ultimo`)).data);
    assert.deepEqual(view.current?.state.points, [11, 3]);
    assert.equal(view.current.state.setOver, 0);
    view = board((await nextSet()).data);
    assert.deepEqual(view.current?.state.setsWon, [1, 0]);
    // The closed set corrected (touched on the sets table): stored, and read back.
    const fixSet = (points: [number, number]) =>
      call('POST', `${mesa(1)}/partido/eventos`, { type: 'setScore', set: 0, points });
    const fixed = await fixSet([11, 8]);
    assert.equal(fixed.status, 200);
    assert.deepEqual(board(fixed.data).current?.state.sets, [[11, 8]]);
    assert.deepEqual(board((await call('PUT', mesa(1))).data).current?.state.sets, [[11, 8]]);
    assert.equal((await fixSet([11, 10])).status, 409);
    // Undone, the set is as it was.
    view = board((await call('DELETE', `${mesa(1)}/partido/eventos/ultimo`)).data);
    assert.deepEqual(view.current?.state.sets, [[11, 3]]);
  });

  it('los nombres se corrigen solo en el marcador', async () => {
    const rename = (data: unknown) => call('PUT', `${mesa(1)}/partido/nombres`, data);
    const renamed = await rename({
      players: [['  Juan Pérez R. '], ['Luis Gómez']],
      delegations: ['ANT', 'VAL'],
    });
    assert.equal(renamed.status, 200);
    const view = board(renamed.data);
    assert.deepEqual(view.current?.players, [['Juan Pérez R.'], ['Luis Gómez']]);
    assert.deepEqual(view.current.delegations, ['ANT', 'VAL']);
    // The score stays.
    assert.deepEqual(view.current.state.setsWon, [1, 0]);
    // Same number of players a side, and no empty names.
    assert.equal(
      (
        await rename({
          players: [
            ['A', 'B'],
            ['C', 'D'],
          ],
        })
      ).status,
      400,
    );
    assert.equal((await rename({ players: [['  '], ['Luis']] })).status, 400);
  });

  it('tarjetas y un solo tiempo muerto por lado', async () => {
    let view = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 1, card: 'A' })).data,
    );
    assert.deepEqual(view.current?.state.cards, [[], ['A']]);
    view = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 0, card: 'TO' }))
        .data,
    );
    assert.ok(view.current?.timeouts[0]);
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 0, card: 'TO' }))
        .status,
      409,
    );
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 0, card: 'X' }))
        .status,
      400,
    );
  });

  it('una tarjeta dada por error se quita (la A con sus AR1 y AR2)', async () => {
    const remove = (side: number, card: string) =>
      call('DELETE', `${mesa(1)}/partido/tarjetas/${String(side)}/${card}`);
    // No yellow and red before the yellow; with it, a point for the other side.
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 0, card: 'AR1' }))
        .status,
      409,
    );
    let view = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 1, card: 'AR1' }))
        .data,
    );
    assert.deepEqual(view.current?.state.points, [1, 0]);
    await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 0, card: 'A' });
    view = board((await remove(1, 'A')).data);
    assert.deepEqual(view.current?.state.cards, [['TO', 'A'], []]);
    // Its point goes with it.
    assert.deepEqual(view.current.state.points, [0, 0]);
    // The time-out goes too, and can be asked for again.
    view = board((await remove(0, 'TO')).data);
    assert.deepEqual(view.current?.state.cards, [['A'], []]);
    assert.equal(view.current.timeouts[0], null);
    assert.equal((await remove(1, 'A')).status, 409);
    assert.equal((await remove(2, 'A')).status, 400);
    assert.equal((await remove(0, 'X')).status, 400);
    view = board((await remove(0, 'A')).data);
    assert.deepEqual(view.current?.state.cards, [[], []]);
    view = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'card', side: 0, card: 'TO' }))
        .data,
    );
    assert.deepEqual(view.current?.state.cards, [['TO'], []]);
  });

  it('el ajuste corrige el set y el W.O. termina el partido', async () => {
    let view = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'adjust', points: [9, 7] })).data,
    );
    assert.deepEqual(view.current?.state.points, [9, 7]);
    view = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'walkover', side: 1 })).data,
    );
    assert.equal(view.current?.state.finished, true);
    assert.equal(view.current.state.winner, 1);
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'point', side: 0 })).status,
      409,
    );
  });

  it('un partido que no es del torneo no toca sus resultados', async () => {
    const tournament = await call('GET', `/torneos/${slug}`);
    assert.equal(tournament.status, 200);
    const categories = tournament.data.categories as { groupStage: unknown }[];
    assert.ok(categories.every((category) => category.groupStage === null));
  });

  it('a mano y en dobles; quitar el partido deja la mesa sin partido, y el terminado vuelve solo si se pide', async () => {
    type Played = Board & { played?: { id: string; order: number; finished: boolean }[] };
    const view = board(
      (
        await call('POST', `${mesa(1)}/partidos`, {
          reference: null,
          competition: 'Exhibición',
          phase: '',
          players: [
            ['Ana', 'Eva'],
            ['Rosa', 'Sol'],
          ],
          bestOf: 3,
        })
      ).data,
    ) as Played;
    assert.equal(view.current?.order, 2);
    assert.equal(view.current.rules.doubles, true);
    assert.equal(view.current.rules.bestOf, 3);
    // The one before (finished by W.O.) is in «Terminados».
    assert.deepEqual(
      view.played?.map(({ order, finished }) => ({ order, finished })),
      [{ order: 1, finished: true }],
    );
    // A point doesn't bring the list (it didn't change).
    const point = board(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'point', side: 0 })).data,
    ) as Played;
    assert.equal(point.played, undefined);

    // Taken off (not finished: deleted): the table is left with none; the finished one stays put.
    const off = board((await call('DELETE', `${mesa(1)}/partido`)).data) as Played;
    assert.equal(off.current, null);
    assert.deepEqual(
      off.played?.map(({ order }) => order),
      [1],
    );
    assert.equal(
      (await call('POST', `${mesa(1)}/partido/eventos`, { type: 'point', side: 0 })).status,
      409,
    );
    // (the assertion above already says the list is there)
    const finished = off.played[0]?.id ?? '';

    // Back on air from «Terminados», to fix its score (only the broadcast's team).
    const back = board(
      (await call('POST', `${mesa(1)}/partidos/${finished}/al-aire`)).data,
    ) as Played;
    assert.equal(back.current?.order, 1);
    assert.deepEqual(back.played, []);
    assert.equal((await call('POST', `${mesa(1)}/partidos/no-esta/al-aire`)).status, 404);
    // A finished one taken off goes back to «Terminados» (it isn't deleted).
    const again = board((await call('DELETE', `${mesa(1)}/partido`)).data) as Played;
    assert.equal(again.current, null);
    assert.deepEqual(
      again.played?.map(({ order }) => order),
      [1],
    );
    // The whole broadcast brings each table's «Terminados» too.
    const all = await call('GET', `/transmision/${slug}`);
    const table1 = (all.data.boards as Played[]).find((entry) => entry.table === 1);
    assert.deepEqual(
      table1?.played?.map(({ order }) => order),
      [1],
    );
    // Sides must match: 1 v 2 is refused.
    assert.equal(
      (await call('POST', `${mesa(1)}/partidos`, { players: [['Ana'], ['Rosa', 'Sol']] })).status,
      400,
    );
  });

  it('equipos: el global del encuentro cuenta los partidos terminados en la mesa', async () => {
    const game = (players: [string[], string[]]) =>
      call('POST', `${mesa(2)}/partidos`, {
        reference: null,
        competition: 'Equipos · U15',
        phase: 'Final',
        players,
        encounter: 'U15|final',
        teams: ['Club Norte', 'Club Sur'],
        bestOf: 1,
      });
    let view = board((await game([['A1'], ['X1']])).data);
    assert.deepEqual(view.current?.encounterScore, [0, 0]);
    await call('PUT', `${mesa(2)}/partido/saque`, { side: 0 });
    view = board(
      (await call('POST', `${mesa(2)}/partido/eventos`, { type: 'adjust', points: [11, 5] })).data,
    );
    // Counted once the match ends: by hand, or by itself after the break.
    assert.deepEqual(view.current?.encounterScore, [0, 0]);
    view = board((await call('POST', `${mesa(2)}/partido/siguiente-set`, { auto: true })).data);
    assert.equal(view.current?.state.finished, true);
    assert.deepEqual(view.current.encounterScore, [1, 0]);
    view = board((await game([['A2'], ['X2']])).data);
    assert.deepEqual(view.current?.encounterScore, [1, 0]);
    view = board(
      (await call('POST', `${mesa(2)}/partido/eventos`, { type: 'walkover', side: 1 })).data,
    );
    assert.deepEqual(view.current?.encounterScore, [1, 1]);
    // A team match needs both teams.
    assert.equal(
      (await call('POST', `${mesa(2)}/partidos`, { players: [['A'], ['B']], encounter: 'x' }))
        .status,
      400,
    );
  });

  it('dejar de transmitir la mesa la borra con sus partidos, pero no con uno en juego', async () => {
    const opened = board((await call('PUT', mesa(4))).data);
    await call('POST', `${mesa(4)}/partidos`, { players: [['A'], ['B']] });
    await call('PUT', `${mesa(4)}/partido/saque`, { side: 0 });
    await call('POST', `${mesa(4)}/partido/eventos`, { type: 'point', side: 0 });
    const stop = () =>
      fetch(`${api}${mesa(4)}`, { method: 'DELETE', headers: { Authorization: auth } });
    // A match with points on air: first it ends or goes off the air.
    assert.equal((await stop()).status, 409);
    assert.equal((await call('DELETE', mesa(4), undefined, otherAuth)).status, 404);
    await call('DELETE', `${mesa(4)}/partido`);
    assert.equal((await stop()).status, 204);
    const boards = (await call('GET', `/transmision/${slug}`)).data.boards as Board[];
    assert.ok(!boards.some((item) => item.table === 4));
    // Its overlay's code stops working; a table not broadcast is left as it is.
    assert.equal((await call('GET', `/vivo/${opened.code}`, undefined, '')).status, 404);
    assert.equal((await stop()).status, 204);
  });
});

describe('Transmisión: encargados (enlace del organizador)', () => {
  interface Access {
    code: string | null;
    broadcasters: { id: string; name: string; email: string }[];
  }

  it('el organizador crea el enlace; quien lo abre con su cuenta entra a la transmisión', async () => {
    // Only the organizer sees and handles the link.
    assert.equal(
      (await call('GET', `/transmision/${slug}/acceso`, undefined, otherAuth)).status,
      404,
    );
    const none = (await call('GET', `/transmision/${slug}/acceso`)).data as unknown as Access;
    assert.equal(none.code, null);
    const link = (await call('POST', `/transmision/${slug}/acceso/enlace`))
      .data as unknown as Access;
    assert.match(link.code ?? '', /^[A-Za-z0-9_-]{16}$/);

    assert.equal(
      (await call('POST', '/transmision/unirse', { code: 'no-existe-este-enlace' }, otherAuth))
        .status,
      404,
    );
    assert.equal((await call('POST', '/transmision/unirse', { code: link.code }, '')).status, 401);
    const joined = await call('POST', '/transmision/unirse', { code: link.code }, otherAuth);
    assert.equal(joined.status, 200);
    assert.deepEqual(joined.data, { slug, name: 'Abierto en vivo' });

    const mine = (await call('GET', '/transmision', undefined, otherAuth)).data as unknown as {
      slug: string;
      tables: number;
    }[];
    assert.deepEqual(
      mine.map((broadcast) => [broadcast.slug, broadcast.tables]),
      [[slug, 4]],
    );
    const access = (await call('GET', `/transmision/${slug}/acceso`)).data as unknown as Access;
    assert.deepEqual(
      access.broadcasters.map((broadcaster) => broadcaster.email),
      ['beto@club.test'],
    );
  });

  it('el encargado lleva los marcadores y ve el torneo, pero no lo cambia', async () => {
    const broadcast = await call('GET', `/transmision/${slug}`, undefined, otherAuth);
    assert.equal(broadcast.status, 200);
    assert.equal(broadcast.data.role, 'broadcaster');
    assert.equal((await call('GET', `/transmision/${slug}`)).data.role, 'organizer');
    const opened = await call('PUT', mesa(4), undefined, otherAuth);
    assert.equal(opened.status, 200);
    const loaded = await call(
      'POST',
      `${mesa(4)}/partidos`,
      { players: [['Uno'], ['Dos']] },
      otherAuth,
    );
    assert.equal(board(loaded.data).current?.rules.bestOf, 3);
    // The tournament, read only: its matches to load the queue.
    const tournament = await call('GET', `/transmision/${slug}/torneo`, undefined, otherAuth);
    assert.equal(tournament.status, 200);
    assert.equal(tournament.data.name, 'Abierto en vivo');
    // The organizer's own routes stay closed to them.
    assert.equal((await call('GET', `/torneos/${slug}`, undefined, otherAuth)).status, 404);
    assert.equal(
      (await call('POST', `/transmision/${slug}/acceso/enlace`, undefined, otherAuth)).status,
      404,
    );
  });

  it('un enlace renovado o quitado ya no deja entrar; y el organizador puede sacar a un encargado', async () => {
    const before = (await call('GET', `/transmision/${slug}/acceso`)).data as unknown as Access;
    const renewed = (await call('POST', `/transmision/${slug}/acceso/enlace`))
      .data as unknown as Access;
    assert.notEqual(renewed.code, before.code);
    assert.equal(
      (await call('POST', '/transmision/unirse', { code: before.code }, otherAuth)).status,
      404,
    );
    // Those who joined stay.
    assert.equal(renewed.broadcasters.length, 1);
    const removedLink = (await call('DELETE', `/transmision/${slug}/acceso/enlace`))
      .data as unknown as Access;
    assert.equal(removedLink.code, null);
    assert.equal(
      (await call('POST', '/transmision/unirse', { code: renewed.code }, otherAuth)).status,
      404,
    );

    const [broadcaster] = renewed.broadcasters;
    assert.ok(broadcaster);
    const left = (
      await call('DELETE', `/transmision/${slug}/acceso/transmisores/${broadcaster.id}`)
    ).data as unknown as Access;
    assert.deepEqual(left.broadcasters, []);
    assert.equal((await call('GET', `/transmision/${slug}`, undefined, otherAuth)).status, 404);
    assert.equal((await call('PUT', mesa(4), undefined, otherAuth)).status, 404);
  });
});

describe('Transmisión: lado público', () => {
  it('se lee por el código, sin sesión; un código renovado deja de servir', async () => {
    const { code } = board((await call('PUT', mesa(1))).data);
    const seen = await call('GET', `/vivo/${code}`, undefined, '');
    assert.equal(seen.status, 200);
    assert.equal(board(seen.data).tournament, 'Abierto en vivo');
    assert.equal((await call('GET', '/vivo/no-existe-este-codigo', undefined, '')).status, 404);
    const renewed = board((await call('POST', `${mesa(1)}/codigo`)).data);
    assert.notEqual(renewed.code, code);
    assert.equal((await call('GET', `/vivo/${code}`, undefined, '')).status, 404);
    assert.equal((await call('GET', `/vivo/${renewed.code}`, undefined, '')).status, 200);
  });

  it('cada mesa lleva su directo de YouTube, que se ve en el lado público', async () => {
    const youtube = `${mesa(4)}/youtube`;
    // Setting it opens the table's scoreboard if it had none.
    const set = await call('PUT', youtube, {
      url: 'https://www.youtube.com/live/dQw4w9WgXcQ?si=x',
    });
    assert.equal(set.status, 200);
    const view = board(set.data) as Board & { youtube: string | null };
    assert.equal(view.youtube, 'dQw4w9WgXcQ');
    const seen = await call('GET', `/vivo/${view.code}`, undefined, '');
    assert.equal(seen.data.youtube, 'dQw4w9WgXcQ');

    const wrong = await call('PUT', youtube, { url: 'https://vimeo.com/123' });
    assert.equal(wrong.status, 400);
    assert.match(String(wrong.data.error), /YouTube/);
    // Still the one before.
    assert.equal(
      (await call('GET', `/vivo/${view.code}`, undefined, '')).data.youtube,
      'dQw4w9WgXcQ',
    );

    assert.equal((await call('PUT', youtube, { url: null })).data.youtube, null);

    // Each side's delegation goes with the match (shown next to the names on air).
    const loaded = await call('POST', `${mesa(4)}/partidos`, {
      players: [['Uno'], ['Dos']],
      delegations: ['ANT', ''],
    });
    assert.equal(loaded.status, 200);
    const current = (loaded.data.current ?? {}) as { delegations?: unknown };
    assert.deepEqual(current.delegations, ['ANT', '']);
    assert.equal(
      (
        await call('POST', `${mesa(4)}/partidos`, {
          players: [['Uno'], ['Dos']],
          delegations: ['ANT'],
        })
      ).status,
      400,
    );
    assert.equal(
      (await call('PUT', youtube, { url: 'https://youtu.be/dQw4w9WgXcQ' }, otherAuth)).status,
      404,
    );
  });

  it('el stream manda el marcador al conectarse y de nuevo con cada cambio', async () => {
    const { code } = board((await call('PUT', mesa(3))).data);
    await call('POST', `${mesa(3)}/partidos`, { players: [['Uno'], ['Dos']], bestOf: 3 });
    await call('PUT', `${mesa(3)}/partido/saque`, { side: 0 });
    const controller = new AbortController();
    const response = await fetch(`${api}/vivo/${code}/eventos`, { signal: controller.signal });
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-type') ?? '', /text\/event-stream/);
    const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
    assert.ok(reader);
    const decoder = new TextDecoder();
    let buffer = '';
    /** The next scoreboard sent. */
    const next = async (): Promise<Board> => {
      for (;;) {
        const end = buffer.indexOf('\n\n');
        if (end >= 0) {
          const chunk = buffer.slice(0, end);
          buffer = buffer.slice(end + 2);
          if (chunk.startsWith('data: ')) return JSON.parse(chunk.slice(6)) as Board;
          continue;
        }
        const { value, done } = await reader.read();
        if (done) throw new Error('El stream se cerró.');
        buffer += decoder.decode(value, { stream: true });
      }
    };
    assert.deepEqual((await next()).current?.state.points, [0, 0]);
    await call('POST', `${mesa(3)}/partido/eventos`, { type: 'point', side: 1 });
    assert.deepEqual((await next()).current?.state.points, [0, 1]);
    controller.abort();
  });
});

describe('Transmisión: árbitro de la mesa (su enlace, sin sesión)', () => {
  it('lleva el partido de su mesa y carga el siguiente de la cola, nada más', async () => {
    const staff = board((await call('PUT', mesa(2))).data);
    const code = staff.refereeCode ?? '';
    assert.match(code, /^[A-Za-z0-9_-]{16,64}$/);
    // The public side doesn't get it.
    assert.equal(
      board((await call('GET', `/vivo/${staff.code}`, undefined, '')).data).refereeCode,
      null,
    );

    const referee = (method: string, path: string, data?: unknown) =>
      call(method, `/arbitro/${code}${path}`, data, '');
    const seen = await referee('GET', '');
    assert.equal(seen.status, 200);
    assert.equal(board(seen.data).table, 2);
    assert.equal((await referee('GET', '/torneo')).status, 200);

    // Only the tournament's matches (the queue), not one written by hand.
    const match = {
      competition: 'U15 · Masculino',
      phase: 'Grupo 1',
      players: [['Juan Pérez'], ['Luis Gómez']],
      stage: 'grupos',
    };
    assert.equal((await referee('POST', '/partidos', { ...match, reference: null })).status, 403);
    const loaded = await referee('POST', '/partidos', { ...match, reference: 'U15|g0|m1' });
    assert.equal(loaded.status, 200);
    assert.deepEqual(board(loaded.data).current?.players, [['Juan Pérez'], ['Luis Gómez']]);

    assert.equal((await referee('PUT', '/partido/saque', { side: 0 })).status, 200);
    const scored = await referee('POST', '/partido/eventos', { type: 'point', side: 0 });
    assert.deepEqual(board(scored.data).current?.state.points, [1, 0]);
    assert.equal(
      (await referee('PUT', '/partido/nombres', { players: [['J. Pérez'], ['L. Gómez']] })).status,
      200,
    );

    // Cards: given and taken off by the referee too.
    await referee('POST', '/partido/eventos', { type: 'card', side: 1, card: 'A' });
    const removed = await referee('DELETE', '/partido/tarjetas/1/A');
    assert.equal(removed.status, 200);
    assert.deepEqual(board(removed.data).current?.state.cards, [[], []]);

    // Not the links, the YouTube video, taking the match off nor bringing a finished one back.
    assert.equal((await referee('POST', '/codigo')).status, 404);
    assert.equal((await referee('PUT', '/youtube', { url: null })).status, 404);
    assert.equal((await referee('DELETE', '/partido')).status, 404);
    assert.equal((await referee('POST', '/partidos/cualquiera/al-aire')).status, 404);
    // The broadcast's team sees what the referee did.
    assert.deepEqual(board((await call('PUT', mesa(2))).data).current?.players, [
      ['J. Pérez'],
      ['L. Gómez'],
    ]);
  });

  it('el torneo llega al árbitro y a los encargados sin documentos ni dueño', async () => {
    const added = await call('POST', `/torneos/${slug}/participantes`, {
      name: 'Nico Ríos',
      gender: 'M',
      delegation: 'Club',
      ranking: null,
      category: 'U15',
      // Kept as 1098765.
      document: '1.098.765',
    });
    assert.equal(added.status, 201);
    const code = board((await call('PUT', mesa(2))).data).refereeCode ?? '';
    // Beto, taken out of the broadcast before, joins it again.
    const link = await call('POST', `/transmision/${slug}/acceso/enlace`);
    assert.equal(
      (await call('POST', '/transmision/unirse', { code: link.data.code }, otherAuth)).status,
      200,
    );
    const seen = [
      await call('GET', `/arbitro/${code}/torneo`, undefined, ''),
      await call('GET', `/transmision/${slug}/torneo`, undefined, otherAuth),
    ];
    for (const { status, data } of seen) {
      assert.equal(status, 200);
      const text = JSON.stringify(data);
      assert.equal(text.includes('1098765'), false);
      assert.equal(text.includes('"document"'), false);
      assert.equal('ownerId' in data, false);
      // The players still come (the queue's names).
      assert.ok((data.players as { name: string }[]).some((player) => player.name === 'Nico Ríos'));
    }
    // The organizer still sees the document.
    const own = (await call('GET', `/torneos/${slug}`)).data;
    assert.ok(JSON.stringify(own).includes('"document":"1098765"'));
    const { id } = (added.data as { added: { id: string } }).added;
    assert.equal((await call('DELETE', `/torneos/${slug}/participantes/${id}`)).status, 200);
    // Beto leaves the broadcast again, as the tests after this one expect.
    const access = (await call('GET', `/transmision/${slug}/acceso`)).data as {
      broadcasters: { id: string }[];
    };
    for (const { id: broadcaster } of access.broadcasters) {
      await call('DELETE', `/transmision/${slug}/acceso/transmisores/${broadcaster}`);
    }
    await call('DELETE', `/transmision/${slug}/acceso/enlace`);
  });

  it('un enlace de árbitro renovado deja de servir', async () => {
    const old = board((await call('PUT', mesa(2))).data).refereeCode ?? '';
    const renewed = board((await call('POST', `${mesa(2)}/codigo-arbitro`)).data).refereeCode ?? '';
    assert.notEqual(renewed, old);
    assert.equal((await call('GET', `/arbitro/${old}`, undefined, '')).status, 404);
    assert.equal(
      (await call('POST', `/arbitro/${old}/partido/eventos`, { type: 'point', side: 0 }, ''))
        .status,
      404,
    );
    assert.equal((await call('GET', `/arbitro/${renewed}`, undefined, '')).status, 200);
    // Only the broadcast's team renews it.
    assert.equal((await call('POST', `${mesa(2)}/codigo-arbitro`, undefined, '')).status, 401);
  });

  it('se desactiva por mesa, y todos se renuevan de una vez', async () => {
    const before = board((await call('PUT', mesa(2))).data).refereeCode ?? '';
    // Only the broadcast's team takes it away.
    assert.equal((await call('DELETE', `${mesa(2)}/codigo-arbitro`, undefined, '')).status, 401);
    const off = await call('DELETE', `${mesa(2)}/codigo-arbitro`);
    assert.equal(off.status, 200);
    assert.equal(board(off.data).refereeCode, null);
    assert.equal((await call('GET', `/arbitro/${before}`, undefined, '')).status, 404);

    // Every table gets a new one (the one taken away too); the old ones stop working.
    const kept = board((await call('PUT', mesa(1))).data).refereeCode ?? '';
    const all = await call('POST', `/transmision/${slug}/codigos-arbitro`);
    assert.equal(all.status, 200);
    const boards = all.data.boards as Board[];
    assert.ok(boards.length >= 2);
    assert.ok(boards.every((entry) => entry.refereeCode !== null && entry.refereeCode !== kept));
    assert.equal((await call('GET', `/arbitro/${kept}`, undefined, '')).status, 404);
    const table2 = boards.find((entry) => entry.table === 2)?.refereeCode ?? '';
    assert.equal((await call('GET', `/arbitro/${table2}`, undefined, '')).status, 200);
    assert.equal(all.data.refereeClosedAfter, null);
  });

  it('deja de funcionar a la medianoche del último día del torneo (hora de Colombia)', async () => {
    // 22:00 in Bogotá is already the next day in UTC.
    assert.equal(colombiaToday(new Date('2026-12-18T03:00:00Z')), '2026-12-17');
    const days = { startDate: '2026-12-20', endDate: '2026-12-21' };
    assert.equal(refereeLinksClosedAfter(days, '2026-12-21'), null);
    assert.equal(refereeLinksClosedAfter(days, '2026-12-22'), '2026-12-21');
    // Without an end date, the start date is the last day; without dates, never.
    assert.equal(refereeLinksClosedAfter({ ...days, endDate: null }, '2026-12-21'), '2026-12-20');
    assert.equal(refereeLinksClosedAfter({ startDate: null, endDate: null }, '2030-01-01'), null);

    // A tournament already over: its referee link answers that it ended.
    const past = await call('POST', '/torneos', {
      name: 'Abierto pasado',
      sport: 'Tenis de mesa',
      format: 'Grupos + eliminación',
      modalities: ['Individual'],
      categories: ['U15'],
      divisions: ['Masculino'],
      startDate: '2020-01-10',
      endDate: '2020-01-11',
      location: '',
      tables: 2,
      defaultGroupSize: 3,
      seeded: false,
      setsPerMatch: 3,
      knockoutSetsPerMatch: 5,
      pointsWin: 2,
      pointsLoss: 1,
      pointsWalkover: 0,
    });
    assert.equal(past.status, 201);
    const pastSlug = String(past.data.id);
    const code =
      board((await call('PUT', `/transmision/${pastSlug}/mesas/1`)).data).refereeCode ?? '';
    const closed = await call('GET', `/arbitro/${code}`, undefined, '');
    assert.equal(closed.status, 410);
    assert.match(String(closed.data.error), /El torneo ya terminó/);
    assert.equal(
      (await call('POST', `/arbitro/${code}/partido/eventos`, { type: 'point', side: 0 }, ''))
        .status,
      410,
    );
    const view = await call('GET', `/transmision/${pastSlug}`);
    assert.equal(view.data.refereeClosedAfter, '2020-01-11');
  });
});

describe('Transmisión: el resultado pasa al torneo', () => {
  interface OfficialMatch {
    result: { sets: [number | null, number | null][]; walkover?: 0 | 1 };
    summary: { finished: boolean; winner: 0 | 1 | null };
    cards: { card: string; reason: string | null }[][];
  }
  const STAGE = encodeURIComponent('U15 · Masculino');
  const official = async (matchIndex: number): Promise<OfficialMatch> => {
    const { data } = await call('GET', `/torneos/${slug}`);
    const competition = (
      data.categories as {
        name: string;
        groupStage: { groups: { matches: OfficialMatch[] }[] } | null;
      }[]
    ).find((category) => category.name === 'U15 · Masculino');
    const match = competition?.groupStage?.groups[0]?.matches[matchIndex];
    assert.ok(match);
    return match;
  };
  const load = (matchIndex: number, bestOf: number | null = null) =>
    call('POST', `${mesa(3)}/partidos`, {
      reference: `U15 · Masculino|g|0|${String(matchIndex)}`,
      competition: 'U15 · Masculino',
      phase: 'Grupo 1',
      players: [['A'], ['B']],
      bestOf,
      stage: 'grupos',
    });
  const adjust = (points: [number, number]) =>
    call('POST', `${mesa(3)}/partido/eventos`, { type: 'adjust', points });
  const nextSet = () => call('POST', `${mesa(3)}/partido/siguiente-set`);
  const saved = (data: Record<string, unknown>) =>
    (data as { saved?: { ok: boolean; message: string } }).saved;

  it('cada set cerrado queda como resultado del partido en su grupo', async () => {
    for (const name of ['Ana Ruiz', 'Beto Gil', 'Caro Paz']) {
      const added = await call('POST', `/torneos/${slug}/participantes`, {
        name,
        gender: 'M',
        delegation: 'Club',
        ranking: null,
        category: 'U15',
      });
      assert.equal(added.status, 201);
    }
    const drawn = await call('POST', `/torneos/${slug}/categorias/${STAGE}/grupos/sorteo`, {
      groupSize: 3,
    });
    assert.equal(drawn.status, 200);

    assert.equal((await load(0)).status, 200);
    await call('PUT', `${mesa(3)}/partido/saque`, { side: 0 });
    // A card, or a point, decides nothing yet.
    const card = (side: number, given: string) =>
      call('POST', `${mesa(3)}/partido/eventos`, { type: 'card', side, card: given });
    assert.equal(saved((await card(0, 'TO')).data), undefined);
    assert.equal(saved((await card(1, 'A')).data), undefined);
    const point = await call('POST', `${mesa(3)}/partido/eventos`, { type: 'point', side: 0 });
    assert.equal(saved(point.data), undefined);
    assert.deepEqual((await official(0)).cards, [[], []]);
    // The organizer writes why the yellow was given; the scoreboard keeps that reason.
    const reason = await call('PUT', `/torneos/${slug}/categorias/${STAGE}/tarjetas`, {
      phase: 'groups',
      groupIndex: 0,
      matchIndex: 0,
      side: 1,
      cards: [{ card: 'A', reason: 'Demora' }],
    });
    assert.equal(reason.status, 200);
    await adjust([11, 5]);
    const first = await nextSet();
    assert.deepEqual(saved(first.data), { ok: true, message: 'Resultado guardado en el torneo.' });
    const closed = await official(0);
    assert.deepEqual(closed.result.sets, [
      [11, 5],
      [null, null],
      [null, null],
    ]);
    assert.deepEqual(closed.cards, [
      [{ card: 'TO', reason: null }],
      [{ card: 'A', reason: 'Demora' }],
    ]);

    await adjust([11, 7]);
    await nextSet();
    const { summary } = await official(0);
    assert.equal(summary.finished, true);
    assert.equal(summary.winner, 0);

    // With the match over, a card taken out goes to the tournament at once.
    const removed = await call('DELETE', `${mesa(3)}/partido/tarjetas/0/TO`);
    assert.equal(saved(removed.data)?.ok, true);
    assert.deepEqual((await official(0)).cards, [[], [{ card: 'A', reason: 'Demora' }]]);
  });

  it('el − que reabre el partido también lo corrige en el torneo', async () => {
    const reopened = await adjust([9, 11]);
    assert.equal(saved(reopened.data)?.ok, true);
    let match = await official(0);
    assert.equal(match.summary.finished, false);
    assert.deepEqual(match.result.sets[1], [null, null]);
    await nextSet();
    match = await official(0);
    assert.deepEqual(match.result.sets.slice(0, 2), [
      [11, 5],
      [9, 11],
    ]);
  });

  it('el W.O. también; y si no se puede guardar, el marcador sigue y lo avisa', async () => {
    await load(1);
    const walkover = await call('POST', `${mesa(3)}/partido/eventos`, {
      type: 'walkover',
      side: 1,
    });
    assert.equal(saved(walkover.data)?.ok, true);
    const match = await official(1);
    assert.equal(match.result.walkover, 0);
    assert.equal(match.summary.winner, 1);

    // Played to best of 5 on the scoreboard, the group plays best of 3: not written.
    await load(2, 5);
    await call('PUT', `${mesa(3)}/partido/saque`, { side: 0 });
    await adjust([11, 2]);
    const refused = await nextSet();
    assert.equal(refused.status, 200);
    assert.equal(saved(refused.data)?.ok, false);
    assert.match(saved(refused.data)?.message ?? '', /mejor de 5.*mejor de 3/);
    assert.deepEqual(board(refused.data).current?.state.setsWon, [1, 0]);
    assert.deepEqual((await official(2)).result.sets[0], [null, null]);
  });
});

describe('Transmisión: diseño del overlay', () => {
  const design = {
    corner: 'top-right',
    size: 'large',
    base: '#0B2F73',
    accent: '#f2610c',
    showMoment: false,
    showDelegations: true,
    showCards: false,
    showSetScores: true,
    shape: 'square',
    nameFont: 'condensed',
    uppercase: false,
    margin: 'small',
    background: 'translucent',
    showServe: false,
    showAccentBar: false,
  };

  it('sin guardar uno, el de siempre; se guarda para todo el torneo', async () => {
    const before = (await call('GET', `/transmision/${slug}`)).data;
    assert.equal((before.overlay as { corner: string }).corner, 'bottom-left');
    const saved = await call('PUT', `/transmision/${slug}/overlay`, design);
    assert.equal(saved.status, 200);
    // The colour is kept in lower case.
    assert.deepEqual(saved.data, { ...design, base: '#0b2f73' });
    const after = (await call('GET', `/transmision/${slug}`)).data;
    assert.deepEqual(after.overlay, saved.data);
  });

  it('el overlay público lo recibe con el marcador', async () => {
    const opened = board((await call('PUT', mesa(1))).data);
    const seen = await call('GET', `/vivo/${opened.code}`, undefined, '');
    assert.equal(seen.status, 200);
    assert.equal((seen.data.overlay as { accent: string }).accent, '#f2610c');
  });

  it('rechaza valores que no sirven, y a quien no lleva la transmisión', async () => {
    const put = (data: unknown, as = auth) => call('PUT', `/transmision/${slug}/overlay`, data, as);
    assert.equal((await put({ ...design, corner: 'middle' })).status, 400);
    assert.equal((await put({ ...design, size: 'huge' })).status, 400);
    assert.equal((await put({ ...design, base: 'red' })).status, 400);
    assert.equal((await put({ ...design, showCards: 'yes' })).status, 400);
    assert.equal((await put({ ...design, shape: 'round' })).status, 400);
    assert.equal((await put({ ...design, nameFont: 'comic' })).status, 400);
    assert.equal((await put({ ...design, margin: 'none' })).status, 400);
    assert.equal((await put({ ...design, background: 'glass' })).status, 400);
    // Every option is required.
    assert.equal((await put({ ...design, showAccentBar: undefined })).status, 400);
    // Beto was taken out of the broadcast (above): to him it doesn't exist.
    assert.equal((await put(design, otherAuth)).status, 404);
    assert.equal((await put(design, '')).status, 401);
  });
});

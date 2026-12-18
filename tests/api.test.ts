// API tests: real HTTP requests against the app (in-memory example tournament).
// Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { inTransaction } from '../src/db/context.ts';
import type { Database } from '../src/db/database.ts';
import { findTournament, preloadTournament } from '../src/repositories/tournament.repository.ts';
import { tournamentView } from '../src/services/tournament.view.ts';
import { startTestApp } from './testApp.ts';

type Json = Record<string, unknown> & {
  error?: string;
  details?: string[];
};

/** Two organizers: the first owns the example tournament, the second owns nothing. */
const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };
const OTHER = { name: 'Beto', email: 'beto@club.test', password: 'clave-de-beto' };

let base = '';
let api = '';
/** "Bearer …" of the owner's session, sent with every request of these tests. */
let auth = '';
/** The app's database, to compare with what is read straight from it. */
let db: Database;
let close: () => Promise<void> = () => Promise.resolve();

async function logIn(account: { email: string; password: string }): Promise<string> {
  const response = await fetch(`${api}/sesion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account),
  });
  const { token } = (await response.json()) as { token: string };
  return `Bearer ${token}`;
}

before(async () => {
  // The fixed accounts are created on start, from ACCOUNTS.
  process.env.ACCOUNTS = JSON.stringify([OWNER, OTHER]);
  const app = await startTestApp();
  api = app.api;
  db = app.db;
  base = `${api}/torneos/open-nacional-2026`;
  close = async () => {
    await app.stop();
    await app.db.close();
  };
  auth = await logIn(OWNER);
});
after(async () => {
  await close();
});

/** The example tournament's only category: groups and bracket go under it. */
const CATEGORY = `/categorias/${encodeURIComponent('Mayores · Masculino')}`;

/**
 * Each category has its own competition (view.categories[]). These tests use the example
 * tournament's only category: its draw, bracket and ranking are copied to the top of the view.
 */
function withCategory(data: Json): Json {
  const flat = (value: unknown): unknown => {
    if (typeof value !== 'object' || value === null) return value;
    const record = value as Record<string, unknown>;
    const categories = record.categories as Record<string, unknown>[] | undefined;
    const first = Array.isArray(categories) ? categories[0] : undefined;
    const view = record.view === undefined ? {} : { view: flat(record.view) };
    if (!first) return { ...record, ...view };
    const { seedIds, groupStage, knockout, ranking } = first;
    return { ...record, ...view, seedIds, groupStage, knockout, ranking };
  };
  return flat(data) as Json;
}

async function call(method: string, path: string, body?: unknown) {
  const scoped = /^\/(grupos|llaves)\b/.test(path) ? `${CATEGORY}${path}` : path;
  const response = await fetch(`${base}${scoped}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: auth },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, data: withCategory((await response.json()) as Json) };
}

interface View {
  players: { id: string; bib: number; name: string }[];
  nextBib: number;
  seedIds: string[];
  groupStage: {
    groups: {
      players: { id: string }[];
      matches: { summary: { finished: boolean; winner: number | null }; notation: string[] }[];
      table: { rows: { points: number }[] };
      finished: number;
    }[];
    withoutGroup: unknown[];
    hasResults: boolean;
  } | null;
  knockout: { size: number; slots: unknown[]; warnings: string[] } | null;
}

describe('API del torneo', () => {
  it('devuelve el torneo de ejemplo', async () => {
    const { status, data } = await call('GET', '');
    const view = data as unknown as View;
    assert.equal(status, 200);
    assert.equal(view.players.length, 16);
    assert.equal(view.nextBib, 17);
    assert.equal(view.seedIds.length, 4);
    assert.equal(view.groupStage, null);
  });

  it('la prueba de salud consulta la base de datos', async () => {
    const response = await fetch(`${api}/health`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok', database: 'ok' });
  });

  it('un cuerpo de más de 5 MB se rechaza con 413 y un mensaje claro', async () => {
    // About 8 MB of JSON.
    const rows = Array.from({ length: 100_000 }, (_, index) => ({
      NOMBRE: `Jugador con un nombre bastante largo ${String(index)}`,
      LIGA: 'Liga de prueba',
    }));
    const response = await fetch(`${base}/participantes/importar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify({ rows, dryRun: true }),
    });
    assert.equal(response.status, 413);
    const { error } = (await response.json()) as { error: string };
    assert.match(error, /demasiado grandes/);
  });

  it('404 si el torneo no existe', async () => {
    const response = await fetch(base.replace('open-nacional-2026', 'no-existe'), {
      headers: { Authorization: auth },
    });
    assert.equal(response.status, 404);
  });

  it('inscribe un jugador y rechaza un Nr. repetido', async () => {
    const added = await call('POST', '/participantes', {
      name: 'Luis Campos',
      delegation: 'Club Norte',
      ranking: 2300,
      gender: 'M',
    });
    assert.equal(added.status, 201);
    assert.equal((added.data.added as { bib: number }).bib, 17);

    const duplicate = await call('POST', '/participantes', {
      name: 'Otro',
      delegation: 'Club Norte',
      bib: 7,
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.data.error, 'El Nr. 7 ya es de Carlos Silva.');

    // A delegation code belongs to one delegation (CUN is Club Universitario's).
    const takenCode = await call('POST', '/participantes', {
      name: 'Otro Código',
      delegation: 'Club Norte',
      delegationCode: 'cun',
      ranking: null,
      gender: 'M',
    });
    assert.equal(takenCode.status, 409);
    assert.equal(takenCode.data.error, 'El código CUN ya es de Club Universitario.');

    // The delegation is required ("Independiente" if none).
    const noDelegation = await call('POST', '/participantes', {
      name: 'Sin Liga',
      delegation: ' ',
      ranking: null,
      gender: 'M',
    });
    assert.equal(noDelegation.status, 400);
    assert.equal(noDelegation.data.error, 'Escribe la liga, delegación o club del jugador.');
  });

  it('importar: vista previa con errores por línea, luego importa', async () => {
    const preview = await call('POST', '/participantes/importar', {
      text: 'Nombre, Delegación, Ranking, Género\nAna Gómez, Club Sur, 1700, M\nMal, X, abc, M',
      dryRun: true,
    });
    // "Mal, X, abc" is the 3rd row (the header counts as row 1).
    assert.deepEqual(preview.data.errors, ['Fila 3: el ranking «abc» no es un número.']);

    const rejected = await call('POST', '/participantes/importar', { text: 'Mal, X, abc' });
    assert.equal(rejected.status, 400);
    assert.equal(rejected.data.details?.length, 1);

    const imported = await call('POST', '/participantes/importar', {
      text: 'Nombre, Delegación, Ranking, Género\nAna Gómez, Club Sur, 1700, M\nPedro Lara; Liga Este; ; M',
    });
    assert.equal(imported.status, 201);
    assert.equal((imported.data.view as View).players.length, 19);
  });

  it('importar sobre inscritos: no duplica y los Nr. ocupados siguen después del último', async () => {
    // Registered: Nr. 1 to 19 (Ana Gómez among them).
    const preview = await call('POST', '/participantes/importar', {
      text: 'Nr, Nombre, Delegación, Género\n7, Nuevo Uno, Club Sur, M\n50, Nuevo Dos, Club Sur, M\n, Nuevo Tres, Club Sur, M\n3, ana gomez, Club Sur, M',
      dryRun: true,
    });
    assert.deepEqual(preview.data.errors, []);
    // Ana Gómez is already registered: not added again.
    assert.equal(preview.data.skippedExisting, 1);
    // Nr. 7 is taken: the next after the highest (50, kept from the file); no Nr.: the next one.
    assert.deepEqual(
      (preview.data.players as { name: string; bib: number }[]).map(({ name, bib }) => [name, bib]),
      [
        ['Nuevo Uno', 51],
        ['Nuevo Dos', 50],
        ['Nuevo Tres', 52],
      ],
    );
    assert.deepEqual(preview.data.notices, [
      'Nuevo Uno: el Nr. 7 ya es de Carlos Silva; se le asigna el Nr. 51.',
    ]);
  });

  it('vista previa y sorteo de grupos', async () => {
    const preview = await call('GET', '/grupos/vista-previa?tamano=4');
    // 19 players in groups of 4: the smaller group is the first one, the bigger ones last.
    assert.deepEqual(preview.data.sizes, [3, 4, 4, 4, 4]);

    const invalid = await call('POST', '/grupos/sorteo', { groupSize: 9 });
    assert.equal(invalid.status, 400);

    // Drawn and deleted: back to before the draw (once only).
    assert.equal((await call('POST', '/grupos/sorteo', { groupSize: 3 })).status, 200);
    const deleted = await call('DELETE', '/grupos/sorteo');
    assert.equal(deleted.status, 200);
    assert.equal((deleted.data as unknown as View).groupStage, null);
    const again = await call('DELETE', '/grupos/sorteo');
    assert.equal(again.status, 409);
    assert.match(String(again.data.error), /no están sorteados/);

    const drawn = await call('POST', '/grupos/sorteo', { groupSize: 4 });
    const view = drawn.data as unknown as View;
    assert.equal(drawn.status, 200);
    assert.ok(view.groupStage);
    assert.equal(view.groupStage.groups.length, 5);
    assert.equal(view.groupStage.withoutGroup.length, 0);
  });

  it('carga sets: el partido termina 3-0 y suma en la tabla', async () => {
    let view: View | null = null;
    for (let set = 0; set < 3; set++) {
      await call('PUT', `/grupos/0/partidos/0/sets/${String(set)}`, { side: 0, value: 11 });
      view = (await call('PUT', `/grupos/0/partidos/0/sets/${String(set)}`, { side: 1, value: 7 }))
        .data as unknown as View;
    }
    assert.ok(view?.groupStage);
    const match = view.groupStage.groups[0].matches[0];
    assert.equal(match.summary.finished, true);
    assert.equal(match.summary.winner, 0);
    assert.deepEqual(match.notation, ['7, 7, 7', '-7, -7, -7']);
    assert.equal(view.groupStage.hasResults, true);

    const redraw = await call('POST', '/grupos/sorteo', { groupSize: 4 });
    assert.equal(redraw.status, 409);
    const deleted = await call('DELETE', '/grupos/sorteo');
    assert.equal(deleted.status, 409);
    assert.match(String(deleted.data.error), /no se puede borrar/);
  });

  it('W.O.: el ausente pierde 3-0 y no se pueden cargar sets encima', async () => {
    const { data } = await call('PUT', '/grupos/0/partidos/1/wo', { absent: 1 });
    const stage = (data as unknown as View).groupStage;
    assert.ok(stage);
    assert.equal(stage.groups[0].matches[1].summary.winner, 0);
    const blocked = await call('PUT', '/grupos/0/partidos/1/sets/0', { side: 0, value: 11 });
    assert.equal(blocked.status, 409);
  });

  it('editar un grupo intercambia jugadores y borra sus resultados', async () => {
    const before = (await call('GET', '')).data as unknown as View;
    const [groupA, groupB] = before.groupStage?.groups ?? [];
    const ids = groupA.players.map((player) => player.id);
    ids[1] = groupB.players[1].id;
    const { status, data } = await call('PUT', '/grupos/0/jugadores', { playerIds: ids });
    const view = data as unknown as View;
    assert.equal(status, 200);
    assert.ok(view.groupStage);
    assert.equal(view.groupStage.groups[0].players[1].id, groupB.players[1].id);
    assert.equal(view.groupStage.groups[1].players[1].id, groupA.players[1].id);
    assert.equal(view.groupStage.groups[0].finished, 0);
  });

  it('edita un jugador: el cambio se ve también en su grupo', async () => {
    const before = (await call('GET', '')).data as unknown as View;
    const target = before.groupStage?.groups[0].players[0];
    assert.ok(target);
    const taken = await call('PUT', `/participantes/${target.id}`, {
      name: 'Otro nombre',
      delegation: 'Club',
      ranking: 1000,
      bib: 12, // Marcos Ruiz
    });
    assert.equal(taken.status, 409);

    const { status, data } = await call('PUT', `/participantes/${target.id}`, {
      name: 'Nombre Editado',
      delegation: 'Club Editado',
      ranking: 1,
      bib: 99,
    });
    const view = data as unknown as View;
    assert.equal(status, 200);
    const edited = view.players.find((player) => player.id === target.id);
    assert.ok(edited);
    assert.equal(edited.name, 'Nombre Editado');
    assert.equal(edited.bib, 99);
    assert.equal(
      (view.groupStage?.groups[0].players[0] as { name?: string } | undefined)?.name,
      'Nombre Editado',
    );
  });

  it('elimina solo a jugadores sin grupo', async () => {
    const before = (await call('GET', '')).data as unknown as View;
    const inGroup = before.groupStage?.groups[0].players[0];
    assert.ok(inGroup);
    const blocked = await call('DELETE', `/participantes/${inGroup.id}`);
    assert.equal(blocked.status, 409);

    const added = await call('POST', '/participantes', {
      name: 'Sin Grupo',
      delegation: 'Club Norte',
      ranking: null,
      gender: 'M',
    });
    const newcomer = added.data.added as { id: string };
    const removed = await call('DELETE', `/participantes/${newcomer.id}`);
    const view = removed.data as unknown as View;
    assert.equal(removed.status, 200);
    assert.equal(view.players.length, before.players.length);
    assert.equal(view.groupStage?.withoutGroup.length, 0);
    assert.equal((await call('DELETE', `/participantes/${newcomer.id}`)).status, 404);
  });

  it('el código de liga es de hasta 20, y borrado a un jugador se le quita a toda su liga', async () => {
    const add = (name: string, delegationCode: string) =>
      call('POST', '/participantes', {
        name,
        delegation: 'Club Sur',
        delegationCode,
        ranking: null,
        gender: 'M',
      });
    const tooLong = await add('Largo Sur', 'A'.repeat(21));
    assert.equal(tooLong.status, 400);
    const first = (await add('Uno Sur', 'B'.repeat(20))).data.added as { id: string };
    const second = (await add('Dos Sur', '')).data.added as { id: string };
    const codes = async () =>
      ((await call('GET', '')).data as unknown as View).players
        .filter((player) => player.id === first.id || player.id === second.id)
        .map((player) => (player as unknown as { delegationCode: string | null }).delegationCode);
    // The second one joins the league with its code.
    assert.deepEqual(await codes(), ['B'.repeat(20), 'B'.repeat(20)]);

    // Left out, the code stays; emptied on purpose, the whole league loses it.
    const edit = (delegationCode?: string | null) =>
      call('PUT', `/participantes/${second.id}`, {
        name: 'Dos Sur',
        delegation: 'Club Sur',
        ranking: null,
        bib: 500,
        ...(delegationCode === undefined ? {} : { delegationCode }),
      });
    assert.equal((await edit()).status, 200);
    assert.deepEqual(await codes(), ['B'.repeat(20), 'B'.repeat(20)]);
    assert.equal((await edit(null)).status, 200);
    assert.deepEqual(await codes(), [null, null]);

    for (const { id } of [first, second]) await call('DELETE', `/participantes/${id}`);
  });

  it('no deja sortear las llaves mientras haya grupos sin terminar', async () => {
    const early = await call('POST', '/llaves/sorteo');
    assert.equal(early.status, 409);
    assert.match(String(early.data.error), /aún no termina/);
  });
});

describe('Configuración del torneo', () => {
  const settings = {
    name: 'Open Nacional 2026 (editado)',
    sport: 'Tenis de mesa',
    format: 'Grupos + eliminación',
    modalities: ['Individual'],
    categories: ['Mayores', 'U13'],
    startDate: '2026-11-20',
    endDate: '2026-11-21',
    location: 'Coliseo Norte',
    tables: 6,
    defaultGroupSize: 4,
    seeded: true,
    setsPerMatch: 3,
    gamePoints: 11,
    winMargin: 2,
    knockoutSetsPerMatch: 5,
    pointsWin: 3,
    pointsLoss: 1,
    pointsWalkover: 0,
  };

  interface SettingsResponse extends View {
    name: string;
    settings: { setsPerMatch: number; setsToWin: number; rulesLocked: boolean };
  }

  it('rechaza valores inválidos', async () => {
    const noCategory = await call('PUT', '/configuracion', { ...settings, categories: [] });
    assert.equal(noCategory.status, 400);
    // Its only category has players: it can't be taken out.
    const removed = await call('PUT', '/configuracion', { ...settings, categories: ['U13'] });
    assert.equal(removed.status, 409);
    const noStart = await call('PUT', '/configuracion', { ...settings, startDate: null });
    assert.equal(noStart.status, 400);
    const points = await call('PUT', '/configuracion', { ...settings, pointsWin: 1 });
    assert.equal(points.status, 400);
    const dates = await call('PUT', '/configuracion', { ...settings, endDate: '2026-11-01' });
    assert.equal(dates.status, 400);
    const sets = await call('PUT', '/configuracion', { ...settings, setsPerMatch: 4 });
    assert.equal(sets.status, 400);
  });

  it('guarda la configuración y aplica las reglas a los partidos', async () => {
    const saved = await call('PUT', '/configuracion', settings);
    const view = saved.data as unknown as SettingsResponse;
    assert.equal(saved.status, 200);
    assert.equal(view.name, settings.name);
    assert.equal(view.settings.setsPerMatch, 3);
    assert.equal(view.settings.setsToWin, 2);
    assert.equal(view.settings.rulesLocked, false);

    // Best of 3 now: two sets finish the match, and a win is worth 3 points.
    let after: SettingsResponse | null = null;
    for (let set = 0; set < 2; set++) {
      await call('PUT', `/grupos/1/partidos/0/sets/${String(set)}`, { side: 0, value: 11 });
      after = (await call('PUT', `/grupos/1/partidos/0/sets/${String(set)}`, { side: 1, value: 5 }))
        .data as unknown as SettingsResponse;
    }
    assert.ok(after?.groupStage);
    assert.equal(after.groupStage.groups[1].matches[0].summary.finished, true);
    assert.ok(after.groupStage.groups[1].table.rows.some((row) => row.points === 3));
    assert.equal(after.settings.rulesLocked, true);
  });

  it('con resultados cargados no deja cambiar las reglas de juego', async () => {
    const locked = await call('PUT', '/configuracion', { ...settings, setsPerMatch: 5 });
    assert.equal(locked.status, 409);
    // Everything else can still change.
    const renamed = await call('PUT', '/configuracion', { ...settings, location: 'Otro lugar' });
    assert.equal(renamed.status, 200);
  });
});

interface Entrant {
  kind: 'player' | 'bye' | 'pending';
  player?: { id: string; bib: number };
}
interface KnockoutMatch {
  round: number;
  index: number;
  entrants: Entrant[];
  playable: boolean;
  summary: { finished: boolean };
  advances: Entrant;
}
interface KnockoutResponse {
  name: string;
  settings: Record<string, unknown>;
  knockout: {
    rounds: KnockoutMatch[][];
    thirdPlace: KnockoutMatch | null;
    champion: { id: string } | null;
    finished: boolean;
    hasResults: boolean;
  };
  groupStage: { groups: { matches: unknown[] }[] };
  ranking: { position: number; player: { id: string }; reached: string }[] | null;
}

describe('Llaves: resultados y avance', () => {
  const knockoutPath = (match: { round: number; index: number }) =>
    `/llaves/rondas/${String(match.round)}/partidos/${String(match.index)}`;

  it('al terminar los grupos se sortean las llaves y se mueve una posición a mano', async () => {
    // Close every group match: the second player never shows up.
    const groups = ((await call('GET', '')).data as unknown as KnockoutResponse).groupStage.groups;
    for (const [groupIndex, group] of groups.entries()) {
      for (let matchIndex = 0; matchIndex < group.matches.length; matchIndex++) {
        await call('PUT', `/grupos/${String(groupIndex)}/partidos/${String(matchIndex)}/wo`, {
          absent: 1,
        });
      }
    }
    const drawn = (await call('POST', '/llaves/sorteo')).data as unknown as View;
    assert.ok(drawn.knockout);
    assert.equal(drawn.knockout.size, 16);
    assert.deepEqual(drawn.knockout.warnings, []);

    const moved = await call('PUT', '/llaves/posiciones/2', {
      slot: { kind: 'qualifier', place: 2, groupIndex: 0 },
    });
    const knockout = (moved.data as unknown as View).knockout;
    assert.ok(knockout);
    assert.deepEqual(knockout.slots[1], { kind: 'qualifier', place: 2, groupIndex: 0 });
    assert.ok(knockout.warnings.some((warning) => warning.includes('grupo 1')));

    // Seeds 1 and 2 are fixed: nobody goes to position 1, and the 1.º G2 can't move.
    const toTop = await call('PUT', '/llaves/posiciones/1', {
      slot: { kind: 'qualifier', place: 2, groupIndex: 3 },
    });
    assert.equal(toTop.status, 409);
    const seedTwo = await call('PUT', '/llaves/posiciones/3', {
      slot: { kind: 'qualifier', place: 1, groupIndex: 1 },
    });
    assert.equal(seedTwo.status, 409);

    // Drawn again (no results yet): the hand move is gone.
    const redrawn = (await call('POST', '/llaves/sorteo')).data as unknown as View;
    assert.deepEqual(redrawn.knockout?.warnings, []);
  });

  it('no deja cargar un partido sin sus dos jugadores', async () => {
    const view = (await call('GET', '')).data as unknown as KnockoutResponse;
    // A next-round match still waits for its players.
    const waiting = view.knockout.rounds.flat().find((match) => !match.playable);
    assert.ok(waiting);
    const blocked = await call('PUT', `${knockoutPath(waiting)}/wo`, { absent: 1 });
    assert.equal(blocked.status, 409);
  });

  it('el ganador avanza a la ronda siguiente', async () => {
    let view = (await call('GET', '')).data as unknown as KnockoutResponse;
    const first = view.knockout.rounds[0].find((match) => match.playable);
    assert.ok(first);
    view = (await call('PUT', `${knockoutPath(first)}/wo`, { absent: 1 }))
      .data as unknown as KnockoutResponse;
    const played = view.knockout.rounds[0][first.index];
    assert.equal(played.summary.finished, true);
    assert.deepEqual(played.advances, played.entrants[0]);
    const next = view.knockout.rounds[1][Math.floor(first.index / 2)];
    assert.deepEqual(next.entrants[first.index % 2], played.entrants[0]);
    assert.equal(view.knockout.hasResults, true);
  });

  it('con resultados en las llaves no se cambian grupos, cuadro ni sets de llaves', async () => {
    assert.equal((await call('PUT', '/grupos/0/partidos/0/wo', { absent: 0 })).status, 409);
    assert.equal((await call('POST', '/llaves/sorteo')).status, 409);
    const moved = await call('PUT', '/llaves/posiciones/1', { slot: { kind: 'bye' } });
    assert.equal(moved.status, 409);
  });

  /** Saves Configuración with the current values, except for `thirdPlaceMatch`. */
  const setThirdPlace = async (thirdPlaceMatch: boolean) => {
    const { name, settings } = (await call('GET', '')).data as unknown as KnockoutResponse;
    return call('PUT', '/configuracion', { ...settings, name, thirdPlaceMatch });
  };

  it('activa el partido por el 3.er puesto', async () => {
    const saved = await setThirdPlace(true);
    assert.equal(saved.status, 200);
    const view = saved.data as unknown as KnockoutResponse;
    assert.equal(view.settings.thirdPlaceMatch, true);
    assert.ok(view.knockout.thirdPlace);
    assert.equal(view.knockout.thirdPlace.playable, false);
  });

  it('se juega hasta el campeón y no se puede cambiar un partido ya superado', async () => {
    let view = (await call('GET', '')).data as unknown as KnockoutResponse;
    for (let round = 0; round < view.knockout.rounds.length; round++) {
      for (const match of view.knockout.rounds[round]) {
        if (match.playable && !match.summary.finished) {
          view = (await call('PUT', `${knockoutPath(match)}/wo`, { absent: 1 }))
            .data as unknown as KnockoutResponse;
        }
      }
    }
    assert.ok(view.knockout.champion);
    const final = view.knockout.rounds.at(-1)?.[0];
    assert.ok(final);
    assert.equal(view.knockout.champion.id, final.entrants[0].player?.id);

    const semi = view.knockout.rounds.at(-2)?.find((match) => match.playable);
    assert.ok(semi);
    const changed = await call('PUT', `${knockoutPath(semi)}/wo`, { absent: 0 });
    assert.equal(changed.status, 409);
  });

  it('con campeón pero sin 3.er puesto, el torneo aún no termina', async () => {
    const view = (await call('GET', '')).data as unknown as KnockoutResponse;
    assert.equal(view.knockout.finished, false);
    assert.equal(view.ranking, null);
    assert.equal(view.knockout.thirdPlace?.playable, true);
  });

  it('al jugar el 3.er puesto sale la clasificación final', async () => {
    const before = (await call('GET', '')).data as unknown as KnockoutResponse;
    const third = before.knockout.thirdPlace;
    assert.ok(third);
    const { data } = await call('PUT', `${knockoutPath(third)}/wo`, { absent: 1 });
    const view = data as unknown as KnockoutResponse;
    assert.equal(view.knockout.finished, true);
    assert.ok(view.ranking);
    // Podium, then shared places (how many depends on the draw and its byes), in order.
    const positions = view.ranking.map((entry) => entry.position);
    assert.deepEqual(positions.slice(0, 5), [1, 2, 3, 4, 5]);
    assert.ok(
      positions.every((position, index) => index === 0 || position >= positions[index - 1]),
    );
    const inGroups = before.groupStage.groups.reduce(
      (sum, group) => sum + (group as unknown as { players: unknown[] }).players.length,
      0,
    );
    assert.equal(view.ranking.length, inGroups);
    assert.equal(view.ranking[0].player.id, view.knockout.champion?.id);
    assert.equal(view.ranking[2].player.id, third.entrants[0].player?.id);
    assert.equal(view.ranking[2].reached, 'Tercer puesto');

    // With its result entered, the semifinals are locked and it can't be turned off.
    const semi = view.knockout.rounds.at(-2)?.[0];
    assert.ok(semi);
    assert.equal((await call('PUT', `${knockoutPath(semi)}/wo`, { absent: 0 })).status, 409);
    assert.equal((await setThirdPlace(false)).status, 409);
  });

  it('borrado el 3.er puesto, se puede quitar y los semifinalistas comparten el 3.º', async () => {
    const before = (await call('GET', '')).data as unknown as KnockoutResponse;
    const third = before.knockout.thirdPlace;
    assert.ok(third);
    await call('PUT', `${knockoutPath(third)}/wo`, { absent: null });
    const saved = await setThirdPlace(false);
    assert.equal(saved.status, 200);
    const view = saved.data as unknown as KnockoutResponse;
    assert.equal(view.knockout.thirdPlace, null);
    assert.deepEqual(
      view.ranking?.slice(0, 5).map((entry) => entry.position),
      [1, 2, 3, 3, 5],
    );
  });
});

describe('Crear torneo', () => {
  const root = () => base.replace(/\/open-nacional-2026$/, '');
  async function request(method: string, path: string, data?: unknown) {
    const response = await fetch(`${root()}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });
    return { status: response.status, data: (await response.json()) as Record<string, unknown> };
  }
  const wizard = {
    name: 'Copa Sub 13 Ñandú',
    sport: 'Tenis de mesa',
    format: 'Grupos + eliminación',
    modalities: ['Individual'],
    categories: ['U11', 'U13'],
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
  };

  it('valida los obligatorios y crea el torneo con toda su configuración', async () => {
    assert.equal((await request('POST', '', { ...wizard, modalities: [] })).status, 400);
    assert.equal((await request('POST', '', { ...wizard, name: ' ' })).status, 400);
    // Tables: a whole number from 1 to 100.
    for (const tables of [0, 101, 2.5, undefined]) {
      assert.equal((await request('POST', '', { ...wizard, tables })).status, 400);
    }
    // Sets to 11 by 2 are fixed (table tennis rules).
    const otherPoints = await request('POST', '', { ...wizard, gamePoints: 21 });
    assert.equal(otherPoints.status, 400);
    assert.match(String(otherPoints.data.error), /11 puntos con 2 de diferencia/);
    assert.equal((await request('POST', '', { ...wizard, winMargin: 1 })).status, 400);

    // They may be left out: 11 and 2 anyway.
    const created = await request('POST', '', {
      ...wizard,
      gamePoints: undefined,
      winMargin: undefined,
    });
    assert.equal(created.status, 201);
    const view = created.data as {
      id: string;
      players: unknown[];
      settings: {
        categories: string[];
        scoring: string;
        qualifiersPerGroup: number;
        gamePoints: number;
        winMargin: number;
        tables: number;
      };
    };
    assert.equal(view.id, 'copa-sub-13-nandu');
    assert.equal(view.settings.tables, 4);
    assert.equal(view.settings.gamePoints, 11);
    assert.equal(view.settings.winMargin, 2);
    assert.deepEqual(view.players, []);
    assert.deepEqual(view.settings.categories, ['U11', 'U13']);
    assert.equal(view.settings.scoring, 'sets');
    assert.equal(view.settings.qualifiersPerGroup, 1);

    // Same name again: a different id.
    const again = await request('POST', '', wizard);
    assert.equal((again.data as { id: string }).id, 'copa-sub-13-nandu-2');

    const list = await request('GET', '');
    const entries = list.data as unknown as { id: string; divisions: string[] }[];
    const listed = entries.find((entry) => entry.id === 'copa-sub-13-nandu');
    assert.ok(listed);
    // Each card shows the tournament's divisions.
    assert.deepEqual(listed.divisions, ['Mixto']);
  });

  const sub11 = `/categorias/${encodeURIComponent('U11 · Mixto')}`;
  const sub13 = `/categorias/${encodeURIComponent('U13 · Mixto')}`;
  interface CategoryData {
    name: string;
    registered: number;
    groupStage: {
      groups: { players: { name: string }[]; matches: { summary: { finished: boolean } }[] }[];
    } | null;
  }
  const categoryOf = (data: Record<string, unknown>, name: string) =>
    (data.categories as CategoryData[]).find((category) => category.name === name);

  it('con «solo sets» se carga el marcador final y no los puntos de cada set', async () => {
    const id = '/copa-sub-13-nandu';
    for (const name of ['Ana', 'Bea', 'Caro']) {
      await request('POST', `${id}/participantes`, {
        name,
        delegation: 'Club',
        ranking: null,
        category: 'U11',
      });
    }
    await request('POST', `${id}${sub11}/grupos/sorteo`, { groupSize: 3 });
    const path = `${id}${sub11}/grupos/0/partidos/0`;
    const bySet = await request('PUT', `${path}/sets/0`, { side: 0, value: 11 });
    assert.equal(bySet.status, 409);
    const tooMany = await request('PUT', `${path}/marcador`, { side: 0, value: 4 });
    assert.equal(tooMany.status, 400);
    await request('PUT', `${path}/marcador`, { side: 0, value: 3 });
    const { data } = await request('PUT', `${path}/marcador`, { side: 1, value: 1 });
    const match = categoryOf(data, 'U11 · Mixto')?.groupStage?.groups.at(0)?.matches.at(0);
    assert.equal(match?.summary.finished, true);
  });

  it('cada categoría tiene sus propios grupos: no se mezclan', async () => {
    const id = '/copa-sub-13-nandu';
    // Two categories: the player's category is required.
    const missing = await request('POST', `${id}/participantes`, {
      name: 'Sin Cat',
      delegation: 'Club',
      ranking: null,
    });
    assert.equal(missing.status, 400);
    for (const name of ['Dani', 'Eva', 'Fer']) {
      await request('POST', `${id}/participantes`, {
        name,
        delegation: 'Club',
        ranking: null,
        category: 'U13',
      });
    }
    const { data } = await request('POST', `${id}${sub13}/grupos/sorteo`, { groupSize: 3 });
    const sub13Names = categoryOf(data, 'U13 · Mixto')?.groupStage?.groups.flatMap((group) =>
      group.players.map((player) => player.name),
    );
    assert.deepEqual(sub13Names?.toSorted(), ['Dani', 'Eva', 'Fer']);
    // U11 keeps its own draw and its result.
    const sub11Names = categoryOf(data, 'U11 · Mixto')?.groupStage?.groups.flatMap((group) =>
      group.players.map((player) => player.name),
    );
    assert.deepEqual(sub11Names?.toSorted(), ['Ana', 'Bea', 'Caro']);
    // A category the tournament doesn't have.
    const unknown = await request('POST', `${id}/categorias/Senior/grupos/sorteo`, {
      groupSize: 3,
    });
    assert.equal(unknown.status, 404);
  });

  it('al importar, cada categoría del archivo se asigna a una del torneo (o no se importa)', async () => {
    const id = '/copa-sub-13-nandu-2';
    const rows = [
      ['NUMBER', 'NOMBRE', 'LIGA', 'GENERO', 'IND', 'CATEG'],
      ['1', 'Gabi', 'AMAGÁ', 'F', 'X', 'PREJUVENIL'],
      ['2', 'Hugo', 'ANDES', 'M', 'X', 'JUVENIL'],
      ['3', 'Iris', 'JERICÓ', 'F', 'X', 'SUB11'],
    ];
    const preview = await request('POST', `${id}/participantes/importar`, { rows, dryRun: true });
    // "SUB11" is "U11" and PREJUVENIL "U13", both the tournament's; JUVENIL is "U15",
    // which it doesn't have: it still needs a decision.
    assert.equal((preview.data.errors as string[]).length, 1);
    const imported = await request('POST', `${id}/participantes/importar`, {
      rows,
      categoryMap: { U15: null },
    });
    assert.equal(imported.status, 201);
    const players = (imported.data.view as { players: { name: string; category: string }[] })
      .players;
    assert.deepEqual(players.map((player) => `${player.name}: ${player.category}`).toSorted(), [
      'Gabi: U13',
      'Iris: U11',
    ]);
  });

  it('al importar, las X de SUB 11, SUB 13… inscriben al jugador en esas categorías también', async () => {
    const id = '/copa-sub-13-nandu-2';
    const rows = [
      ['NOMBRE', 'LIGA', 'GENERO', 'IND', 'CATEG', 'SUB 11', 'SUB 13', 'SUB 15'],
      ['Jose Ruiz', 'ANDES', 'M', 'X', 'SUB11', 'X', 'X', 'X'],
    ];
    const preview = await request('POST', `${id}/participantes/importar`, { rows, dryRun: true });
    // U15 isn't one of the tournament's categories: that X is ignored, with a notice.
    assert.deepEqual(preview.data.errors, []);
    assert.deepEqual(preview.data.notices, [
      'U15: no es categoría de este torneo; esas X no se tienen en cuenta.',
    ]);
    const imported = await request('POST', `${id}/participantes/importar`, { rows });
    assert.equal(imported.status, 201);
    const view = imported.data.view as {
      players: { name: string; category: string; categories: string[] }[];
      categories: { name: string; registered: number }[];
    };
    const jose = view.players.find((player) => player.name === 'Jose Ruiz');
    assert.ok(jose);
    assert.equal(jose.category, 'U11');
    assert.deepEqual(jose.categories, ['U11', 'U13']);
    // He plays in both competitions (the tournament is mixed): one more in each.
    const before = preview.data as { players: unknown[] };
    assert.equal(before.players.length, 1);
    const names = (key: string) =>
      (imported.data.view as { categories: { name: string; registered: number }[] }).categories
        .filter((competition) => competition.name === key)
        .map((competition) => competition.registered);
    assert.deepEqual(names('U11 · Mixto'), [2]);
    assert.deepEqual(names('U13 · Mixto'), [2]);
  });

  it('al importar, la X en una categoría menor a la propia no inscribe al jugador ahí', async () => {
    const id = '/copa-sub-13-nandu-2';
    const rows = [
      ['NOMBRE', 'LIGA', 'GENERO', 'IND', 'CATEG', 'SUB 11', 'SUB 13'],
      // PREJUVENIL is U13: the X under SUB 11 is playing down.
      ['Tomás Vélez', 'ANDES', 'M', 'X', 'PREJUVENIL', 'X', 'X'],
    ];
    const preview = await request('POST', `${id}/participantes/importar`, { rows, dryRun: true });
    assert.deepEqual(preview.data.errors, []);
    assert.deepEqual(preview.data.notices, [
      '1 jugador marcado con X en una categoría menor a la suya: no se inscribe ahí (se juega en la categoría propia o en una mayor).',
    ]);
    const players = preview.data.players as { category: string; categories: string[] }[];
    assert.deepEqual(
      players.map(({ category, categories }) => [category, categories]),
      [['U13', ['U13']]],
    );
  });

  it('al volver a subir el archivo, a los ya inscritos se les suman las categorías nuevas', async () => {
    const id = '/copa-sub-13-nandu-2';
    // Iris (U11) was imported with no other category; now she also has an X in SUB 13.
    const rows = [
      ['NOMBRE', 'LIGA', 'GENERO', 'IND', 'CATEG', 'SUB 11', 'SUB 13'],
      ['Iris', 'JERICÓ', 'F', 'X', 'SUB11', 'X', 'X'],
      // Already with both: nothing new.
      ['Jose Ruiz', 'ANDES', 'M', 'X', 'SUB11', 'X', 'X'],
    ];
    const preview = await request('POST', `${id}/participantes/importar`, { rows, dryRun: true });
    assert.deepEqual(preview.data.players, []);
    assert.equal(preview.data.skippedExisting, 1);
    assert.deepEqual(
      (preview.data.updates as { name: string; add: string[] }[]).map(({ name, add }) => [
        name,
        add,
      ]),
      [['Iris', ['U13']]],
    );
    const imported = await request('POST', `${id}/participantes/importar`, { rows });
    assert.equal(imported.status, 201);
    const players = (imported.data.view as { players: { name: string; categories: string[] }[] })
      .players;
    assert.deepEqual(players.find((player) => player.name === 'Iris')?.categories, ['U11', 'U13']);
    // Nothing new at all: nothing to import.
    const again = await request('POST', `${id}/participantes/importar`, { rows });
    assert.equal(again.status, 400);
  });

  it('al importar, un código de liga no válido se reemplaza por el que escriba el organizador (o queda sin código)', async () => {
    const id = '/copa-sub-13-nandu-2';
    // 22 letters: longer than a code (up to 20).
    const long = 'MUNICIPIODEANGELOPOLIS';
    const rows = [
      ['NOMBRE', 'LIGA', 'CODIGO', 'GENERO', 'IND', 'CATEG'],
      ['Lina Mora', 'ANGELÓPOLIS', long, 'F', 'X', 'SUB11'],
      ['Sara Mora', 'ANGELÓPOLIS', long, 'F', 'X', 'SUB11'],
    ];
    const url = `${id}/participantes/importar`;
    const preview = await request('POST', url, { rows, dryRun: true });
    assert.deepEqual(preview.data.errors, []);
    assert.deepEqual(preview.data.badCodes, [{ code: long, count: 2, replacement: null }]);
    assert.deepEqual(preview.data.notices, [
      `«${long}»: el código de liga es de hasta 20 letras o números; escribe uno en su lugar o se importa sin código (la liga conserva su nombre).`,
    ]);
    // A code written that isn't valid either blocks the import.
    const wrong = await request('POST', url, {
      rows,
      dryRun: true,
      codeMap: { [long]: 'ANGEL POLIS' },
    });
    assert.deepEqual(wrong.data.errors, [
      `«ANGEL POLIS» (en lugar de «${long}»): el código de liga es de hasta 20 letras o números.`,
    ]);
    const imported = await request('POST', url, { rows, codeMap: { [long]: 'ang' } });
    assert.equal(imported.status, 201);
    const players = (
      imported.data.view as {
        players: { name: string; delegation: string; delegationCode: string | null }[];
      }
    ).players.filter((player) => player.name.endsWith('Mora'));
    assert.deepEqual(
      players.map((player) => `${player.delegation} ${String(player.delegationCode)}`),
      ['ANGELÓPOLIS ANG', 'ANGELÓPOLIS ANG'],
    );
  });

  it('al importar, las ligas escritas de otra forma se unen en una (leagueMap)', async () => {
    const url = '/copa-sub-13-nandu-2/participantes/importar';
    const rows = [
      ['NOMBRE', 'LIGA', 'CODIGO', 'GENERO', 'IND', 'CATEG'],
      ['Ada Ruiz', 'El Carmen de Viboral', '', 'F', 'X', 'SUB11'],
      ['Bea Ruiz', 'Carmen de viboral', 'CDV', 'F', 'X', 'SUB11'],
      ['Cata Ruiz', 'Angelopolis FC', '', 'F', 'X', 'SUB11'],
    ];
    // The preview suggests the ones alike (the registered ANGELÓPOLIS too); nothing is joined.
    const preview = await request('POST', url, { rows, dryRun: true });
    const leagues = preview.data.leagues as {
      name: string;
      target: string | null;
      similar: string[];
    }[];
    assert.deepEqual(
      leagues.map(({ name, target, similar }) => [name, target, similar]),
      [
        ['Angelopolis FC', null, ['ANGELÓPOLIS']],
        ['Carmen de viboral', null, ['El Carmen de Viboral']],
        ['El Carmen de Viboral', null, ['Carmen de viboral']],
      ],
    );
    assert.ok((preview.data.registeredLeagues as string[]).includes('ANGELÓPOLIS'));

    // Two leagues joined into each other can't be.
    const loop = await request('POST', url, {
      rows,
      dryRun: true,
      leagueMap: {
        'Carmen de viboral': 'El Carmen de Viboral',
        'el carmen de viboral': 'Carmen de Viboral',
      },
    });
    assert.equal(loop.status, 400);

    const leagueMap = {
      'Carmen de viboral': 'El Carmen de Viboral',
      'Angelopolis FC': 'ANGELÓPOLIS',
    };
    const joined = await request('POST', url, { rows, dryRun: true, leagueMap });
    assert.deepEqual(
      (joined.data.leagues as { target: string | null }[]).map(({ target }) => target),
      ['ANGELÓPOLIS', 'El Carmen de Viboral', null],
    );
    const imported = await request('POST', url, { rows, leagueMap });
    assert.equal(imported.status, 201);
    const players = (
      imported.data.view as {
        players: { name: string; delegation: string; delegationCode: string | null }[];
      }
    ).players.filter((player) => player.name.endsWith('Ruiz') && player.name !== 'Jose Ruiz');
    // The league that gets others keeps one code for all: the registered one, or the file's.
    assert.deepEqual(
      players.map(
        (player) => `${player.name}: ${player.delegation} ${String(player.delegationCode)}`,
      ),
      [
        'Ada Ruiz: El Carmen de Viboral CDV',
        'Bea Ruiz: El Carmen de Viboral CDV',
        'Cata Ruiz: ANGELÓPOLIS ANG',
      ],
    );
  });

  it('con un grupo único no hay llaves: la tabla del grupo es el resultado final', async () => {
    const id = '/copa-sub-13-nandu';
    // U11 has a single group of 3 (match 0 already 3-1): play the other two.
    for (const match of [1, 2]) {
      const path = `${id}${sub11}/grupos/0/partidos/${String(match)}/marcador`;
      await request('PUT', path, { side: 0, value: 3 });
      await request('PUT', path, { side: 1, value: 0 });
    }
    const { data } = await request('GET', id);
    const sub11View = categoryOf(data, 'U11 · Mixto') as CategoryData & {
      finished: boolean;
      singleGroup: boolean;
      champion: { name: string } | null;
      ranking: { position: number; reached: string; player: { name: string } }[] | null;
    };
    assert.equal(sub11View.singleGroup, true);
    assert.equal(sub11View.finished, true);
    const ranking = sub11View.ranking ?? [];
    assert.deepEqual(
      ranking.map((entry) => entry.position),
      [1, 2, 3],
    );
    const [first] = ranking;
    assert.ok(first);
    assert.equal(first.reached, 'Campeón');
    assert.equal(sub11View.champion?.name, first.player.name);
    const knockout = await request('POST', `${id}${sub11}/llaves/sorteo`);
    assert.equal(knockout.status, 409);
  });

  it('un empate que nada desempata se resuelve con el orden del sorteo', async () => {
    const created = await request('POST', '', { ...wizard, name: 'Copa Desempate' });
    const id = `/${(created.data as { id: string }).id}`;
    for (const name of ['Ana', 'Bea', 'Caro']) {
      await request('POST', `${id}/participantes`, {
        name,
        delegation: 'Club',
        ranking: null,
        category: 'U11',
      });
    }
    const drawn = await request('POST', `${id}${sub11}/grupos/sorteo`, { groupSize: 3 });
    const players = (
      categoryOf(drawn.data, 'U11 · Mixto')?.groupStage?.groups[0]?.players as unknown as {
        id: string;
      }[]
    ).map((player) => player.id);
    const tiePath = `${id}${sub11}/grupos/0/desempate`;

    // Before the group ends there's no tie to settle.
    assert.equal((await request('PUT', tiePath, { playerIds: players })).status, 409);

    // Order 1-3, 1-2, 2-3: everyone beats one and loses to another by W.O.: all equal.
    let data: Record<string, unknown> = {};
    for (const [match, absent] of [
      [0, 1],
      [1, 0],
      [2, 0],
    ] as const) {
      data = (
        await request('PUT', `${id}${sub11}/grupos/0/partidos/${String(match)}/wo`, { absent })
      ).data;
    }
    type TieGroup = {
      qualifiers: ({ id: string } | null)[];
      qualificationPending: boolean;
      table: { ties: { decidedBy: string }[] };
    };
    const groupOf = (view: Record<string, unknown>) =>
      categoryOf(view, 'U11 · Mixto')?.groupStage?.groups[0] as unknown as TieGroup;
    assert.equal(groupOf(data).table.ties[0]?.decidedBy, 'unresolved');

    // Only those exact players, all of them.
    const [first, second, third] = players;
    assert.ok(first && second && third);
    assert.equal((await request('PUT', tiePath, { playerIds: [first, second] })).status, 400);

    const settled = await request('PUT', tiePath, { playerIds: [third, first, second] });
    assert.equal(settled.status, 200);
    const group = groupOf(settled.data);
    assert.equal(group.table.ties[0]?.decidedBy, 'draw');
    assert.equal(group.qualificationPending, false);
    assert.equal(group.qualifiers[0]?.id, third);

    // An empty list removes the drawn order.
    const cleared = await request('PUT', tiePath, { playerIds: [] });
    assert.equal(groupOf(cleared.data).table.ties[0]?.decidedBy, 'unresolved');
  });

  it('las ramas también se separan: masculino y femenino juegan aparte', async () => {
    const mixedWithOthers = await request('POST', '', {
      ...wizard,
      divisions: ['Mixto', 'Femenino'],
    });
    assert.equal(mixedWithOthers.status, 400);

    const created = await request('POST', '', {
      ...wizard,
      name: 'Copa por ramas',
      categories: ['U13'],
      divisions: ['Masculino', 'Femenino'],
    });
    const id = `/${String(created.data.id)}`;
    assert.deepEqual(
      (created.data.categories as CategoryData[]).map((competition) => competition.name),
      ['U13 · Masculino', 'U13 · Femenino'],
    );
    // Without a gender there is no division to play in.
    const noGender = await request('POST', `${id}/participantes`, {
      name: 'X',
      delegation: 'Club',
      ranking: null,
    });
    assert.equal(noGender.status, 400);
    for (const [name, gender] of [
      ['Ana', 'F'],
      ['Bea', 'F'],
      ['Caro', 'F'],
      ['Dani', 'M'],
      ['Elio', 'M'],
      ['Fede', 'M'],
    ]) {
      await request('POST', `${id}/participantes`, {
        name,
        delegation: 'Club',
        gender,
        ranking: null,
      });
    }
    const women = `/categorias/${encodeURIComponent('U13 · Femenino')}`;
    const { data } = await request('POST', `${id}${women}/grupos/sorteo`, { groupSize: 3 });
    const names = categoryOf(data, 'U13 · Femenino')?.groupStage?.groups.flatMap((group) =>
      group.players.map((player) => player.name),
    );
    assert.deepEqual(names?.toSorted(), ['Ana', 'Bea', 'Caro']);
    assert.equal(categoryOf(data, 'U13 · Masculino')?.registered, 3);

    // Two divisions with a draw can't become one mixed draw.
    const merged = await request('PUT', `${id}/configuracion`, {
      ...wizard,
      name: 'Copa por ramas',
      categories: ['U13'],
      divisions: ['Mixto'],
    });
    assert.equal(merged.status, 409);
  });

  it('con una sola rama y grupos sorteados se puede cambiar a mixto (el sorteo se mantiene)', async () => {
    const settings = {
      ...wizard,
      name: 'Copa masculina',
      categories: ['U13'],
      divisions: ['Masculino'],
    };
    const created = await request('POST', '', settings);
    const id = `/${String(created.data.id)}`;
    for (const name of ['Dani', 'Elio', 'Fede']) {
      await request('POST', `${id}/participantes`, {
        name,
        delegation: 'Club',
        gender: 'M',
        ranking: null,
      });
    }
    const men = `/categorias/${encodeURIComponent('U13 · Masculino')}`;
    const drawn = await request('POST', `${id}${men}/grupos/sorteo`, { groupSize: 3 });
    const groupsOf = (view: Record<string, unknown>, key: string) =>
      categoryOf(view, key)?.groupStage?.groups.map((group) =>
        group.players.map((player) => player.name),
      );
    const before = groupsOf(drawn.data, 'U13 · Masculino');
    assert.ok(before);

    const mixed = await request('PUT', `${id}/configuracion`, {
      ...settings,
      divisions: ['Mixto'],
    });
    assert.equal(mixed.status, 200);
    assert.deepEqual(
      (mixed.data.categories as CategoryData[]).map((competition) => competition.name),
      ['U13 · Mixto'],
    );
    assert.deepEqual(groupsOf(mixed.data, 'U13 · Mixto'), before);

    // And back: every player is a man, so the draw moves to Masculino again.
    const back = await request('PUT', `${id}/configuracion`, settings);
    assert.equal(back.status, 200);
    assert.deepEqual(groupsOf(back.data, 'U13 · Masculino'), before);

    // Femenino would leave these men without a competition: refused.
    await request('PUT', `${id}/configuracion`, { ...settings, divisions: ['Mixto'] });
    const women = await request('PUT', `${id}/configuracion`, {
      ...settings,
      divisions: ['Femenino'],
    });
    assert.equal(women.status, 409);
  });

  it('programa día, hora y mesa de cada partido', async () => {
    const created = await request('POST', '', {
      ...wizard,
      name: 'Copa programada',
      categories: ['U11'],
    });
    const id = `/${String(created.data.id)}`;
    for (const name of ['Ana', 'Bea', 'Caro']) {
      await request('POST', `${id}/participantes`, { name, delegation: 'Club', ranking: null });
    }
    const stage = `${id}/categorias/${encodeURIComponent('U11 · Mixto')}`;
    await request('POST', `${stage}/grupos/sorteo`, { groupSize: 3 });
    const first = { phase: 'groups', groupIndex: 0, matchIndex: 0 };
    interface ScheduledGroup {
      matches: {
        schedule: { date: string | null; time: string | null; table: number | null } | null;
      }[];
    }
    const groupOf = (view: Record<string, unknown>) =>
      categoryOf(view, 'U11 · Mixto')?.groupStage?.groups[0] as unknown as ScheduledGroup;

    const saved = await request('PUT', `${stage}/programacion`, {
      ...first,
      date: '2026-12-05',
      time: '09:30',
      table: 2,
    });
    assert.equal(saved.status, 200);
    assert.deepEqual(groupOf(saved.data).matches[0]?.schedule, {
      date: '2026-12-05',
      time: '09:30',
      table: 2,
      end: null,
      fromProgram: false,
    });
    assert.equal(groupOf(saved.data).matches[1]?.schedule, null);

    // The table must exist (the tournament has 4), the time be HH:MM, the match exist.
    const noTable = await request('PUT', `${stage}/programacion`, {
      ...first,
      date: null,
      time: null,
      table: 9,
    });
    assert.equal(noTable.status, 400);
    const badTime = await request('PUT', `${stage}/programacion`, {
      ...first,
      date: null,
      time: '25:00',
      table: null,
    });
    assert.equal(badTime.status, 400);
    const missing = await request('PUT', `${stage}/programacion`, {
      ...first,
      matchIndex: 9,
      date: null,
      time: null,
      table: 1,
    });
    assert.equal(missing.status, 404);

    // Everything empty removes it; a new draw clears the whole schedule.
    const cleared = await request('PUT', `${stage}/programacion`, {
      ...first,
      date: null,
      time: null,
      table: null,
    });
    assert.equal(groupOf(cleared.data).matches[0]?.schedule, null);
    await request('PUT', `${stage}/programacion`, {
      ...first,
      date: null,
      time: '10:00',
      table: 1,
    });
    const redrawn = await request('POST', `${stage}/grupos/sorteo`, { groupSize: 3 });
    assert.equal(groupOf(redrawn.data).matches[0]?.schedule, null);

    // The program: the group in a block of a day takes its matches there, unless a match has
    // its own schedule (which wins).
    const day = {
      id: 'd1',
      date: '2026-12-05',
      rows: [
        {
          id: 'r1',
          start: '08:00',
          end: '10:00',
          pause: null,
          cells: { '3': { kind: 'group', competition: 'U11 · Mixto', groupIndex: 0 } },
        },
        { id: 'r2', start: '10:00', end: '11:00', pause: 'ALMUERZO', cells: {} },
      ],
    };
    const grid = `${stage}/programacion/grilla`;
    const programmed = await request('PUT', grid, { program: { days: [day] }, code: 'im' });
    assert.equal(programmed.status, 200);
    assert.deepEqual(groupOf(programmed.data).matches[1]?.schedule, {
      date: '2026-12-05',
      time: '08:00',
      end: '10:00',
      table: 3,
      fromProgram: true,
    });
    assert.deepEqual(programmed.data.eventCodes, { 'U11 · Mixto': 'IM' });
    assert.equal((programmed.data.program as { days: unknown[] }).days.length, 1);
    // Without the lengths, the defaults (an encounter of Equipos, 2 hours).
    assert.deepEqual((programmed.data.program as { minutes: unknown }).minutes, {
      match: 20,
      group: 60,
      encounter: 120,
    });
    const timed = await request('PUT', grid, {
      program: { days: [day], minutes: { match: 25, group: 70, encounter: 100 } },
      code: 'im',
    });
    assert.deepEqual((timed.data.program as { minutes: unknown }).minutes, {
      match: 25,
      group: 70,
      encounter: 100,
    });
    // An encounter's length not sent (an older client): its default.
    const older = await request('PUT', grid, {
      program: { days: [day], minutes: { match: 25, group: 70 } },
      code: 'im',
    });
    assert.equal((older.data.program as { minutes: { encounter: number } }).minutes.encounter, 120);
    const tooLong = await request('PUT', grid, {
      program: { days: [day], minutes: { match: 25, group: 70, encounter: 600 } },
    });
    assert.equal(tooLong.status, 400);
    const own = await request('PUT', `${stage}/programacion`, {
      ...first,
      date: null,
      time: '09:15',
      table: 1,
    });
    assert.equal(groupOf(own.data).matches[0]?.schedule?.time, '09:15');
    assert.equal(groupOf(own.data).matches[1]?.schedule?.time, '08:00');

    // One match of the group in a cell of its own: it goes there, the rest stay with the group.
    const single = {
      ...day,
      rows: [
        ...day.rows,
        {
          id: 'r3',
          start: '11:00',
          end: '11:30',
          pause: null,
          cells: {
            '4': { kind: 'match', competition: 'U11 · Mixto', groupIndex: 0, matchIndex: 2 },
          },
        },
      ],
    };
    const split = await request('PUT', grid, { program: { days: [single] }, code: 'im' });
    assert.equal(split.status, 200);
    assert.equal(groupOf(split.data).matches[2]?.schedule?.table, 4);
    assert.equal(groupOf(split.data).matches[2]?.schedule?.time, '11:00');
    assert.equal(groupOf(split.data).matches[1]?.schedule?.table, 3);

    // Checked: tables that exist, real competitions, pauses without matches, one date per day.
    const wrong = [
      { ...day, rows: [{ ...day.rows[0], cells: { '9': day.rows[0]?.cells['3'] } }] },
      {
        ...day,
        rows: [
          {
            ...day.rows[0],
            cells: { '1': { kind: 'group', competition: 'U13 · Mixto', groupIndex: 0 } },
          },
        ],
      },
      { ...day, rows: [{ ...day.rows[1], cells: day.rows[0]?.cells }] },
      { ...day, rows: [{ ...day.rows[0], start: '11:00' }] },
      // Only drawn groups and matches: there is one group of 3 (3 matches), a bracket of 2.
      ...[
        { kind: 'group', competition: 'U11 · Mixto', groupIndex: 1 },
        { kind: 'match', competition: 'U11 · Mixto', groupIndex: 0, matchIndex: 3 },
        { kind: 'round', competition: 'U11 · Mixto', players: 64 },
      ].map((cell) => ({ ...day, rows: [{ ...day.rows[0], cells: { '1': cell } }] })),
    ];
    for (const bad of wrong) {
      const refused = await request('PUT', grid, { program: { days: [bad] } });
      assert.equal(refused.status, 400);
    }
    const twice = await request('PUT', grid, {
      program: { days: [day, { ...day, id: 'd2' }] },
    });
    assert.equal(twice.status, 400);

    // Each category is programmed once its groups are drawn.
    const undrawn = await request('POST', '', { ...wizard, name: 'Copa sin sorteo' });
    const [competition = ''] = (undrawn.data.categories as { name: string }[]).map((c) => c.name);
    const early = await request(
      'PUT',
      `/${String(undrawn.data.id)}/categorias/${encodeURIComponent(competition)}/programacion/grilla`,
      {
        program: {
          days: [
            {
              ...day,
              rows: [
                { ...day.rows[0], cells: { '1': { kind: 'group', competition, groupIndex: 0 } } },
              ],
            },
          ],
        },
      },
    );
    assert.equal(early.status, 400);
    assert.match(String(early.data.error), /grupos sorteados/);
  });

  it('registra tarjetas y tiempo fuera de cada jugador de un partido, en orden', async () => {
    const created = await request('POST', '', {
      ...wizard,
      name: 'Copa con tarjetas',
      categories: ['U11'],
    });
    const id = `/${String(created.data.id)}`;
    for (const name of ['Ana', 'Bea', 'Caro']) {
      await request('POST', `${id}/participantes`, { name, delegation: 'Club', ranking: null });
    }
    const stage = `${id}/categorias/${encodeURIComponent('U11 · Mixto')}`;
    await request('POST', `${stage}/grupos/sorteo`, { groupSize: 3 });
    const match = { phase: 'groups', groupIndex: 0, matchIndex: 1 };
    const cardsOf = (view: Record<string, unknown>) =>
      (
        categoryOf(view, 'U11 · Mixto')?.groupStage?.groups[0] as unknown as {
          matches: { cards: [{ card: string; reason: string | null }[], unknown[]] }[];
        }
      ).matches[1]?.cards;

    // Each card with its reason (a time-out has none). AR2 without AR1 is left out; the order
    // is A, AR1, AR2, TO whatever is sent.
    const set = await request('PUT', `${stage}/tarjetas`, {
      ...match,
      side: 1,
      cards: [
        { card: 'TO', reason: 'no aplica' },
        { card: 'AR2', reason: 'x' },
        { card: 'A', reason: '  Demora el juego ' },
      ],
    });
    assert.equal(set.status, 200);
    assert.deepEqual(cardsOf(set.data), [
      [],
      [
        { card: 'A', reason: 'Demora el juego' },
        { card: 'TO', reason: null },
      ],
    ]);
    const more = await request('PUT', `${stage}/tarjetas`, {
      ...match,
      side: 0,
      cards: ['A', { card: 'AR1', reason: 'Lanzó la raqueta' }],
    });
    assert.deepEqual(cardsOf(more.data).at(0), [
      { card: 'A', reason: null },
      { card: 'AR1', reason: 'Lanzó la raqueta' },
    ]);

    const wrong = await request('PUT', `${stage}/tarjetas`, { ...match, side: 0, cards: ['R'] });
    assert.equal(wrong.status, 400);
    const long = await request('PUT', `${stage}/tarjetas`, {
      ...match,
      side: 0,
      cards: [{ card: 'A', reason: 'x'.repeat(201) }],
    });
    assert.equal(long.status, 400);
    const missing = await request('PUT', `${stage}/tarjetas`, {
      ...match,
      matchIndex: 9,
      side: 0,
      cards: ['A'],
    });
    assert.equal(missing.status, 404);

    // A new draw clears them.
    const redrawn = await request('POST', `${stage}/grupos/sorteo`, { groupSize: 3 });
    assert.deepEqual(cardsOf(redrawn.data), [[], []]);
  });

  it('elimina a todos los jugadores (y sus grupos) solo si no hay resultados', async () => {
    // This one has a result entered: not allowed.
    const blocked = await request('DELETE', '/copa-sub-13-nandu/participantes');
    assert.equal(blocked.status, 409);

    const id = '/copa-sub-13-nandu-2';
    await request('POST', `${id}/participantes`, {
      name: 'Juan',
      delegation: 'Club',
      ranking: null,
      category: 'U11',
    });
    await request('POST', `${id}${sub11}/grupos/sorteo`, { groupSize: 3 });
    const { status, data } = await request('DELETE', `${id}/participantes`);
    assert.equal(status, 200);
    assert.deepEqual(data.players, []);
    assert.equal(categoryOf(data, 'U11 · Mixto')?.groupStage, null);
  });

  it('Libre (integrado): hombres y mujeres juntos, solo individual, aunque Mayores vaya por ramas', async () => {
    const created = await request('POST', '', {
      ...wizard,
      name: 'Copa Libre',
      modalities: ['Individual', 'Dobles'],
      categories: ['U11', 'Mayores', 'Libre'],
      divisions: ['Masculino'],
    });
    assert.equal(created.status, 201);
    const id = `/${String(created.data.id)}`;
    // Libre: a single mixed competition, and none in Dobles.
    assert.deepEqual(
      (created.data.categories as CategoryData[]).map((competition) => competition.name),
      [
        'U11 · Masculino',
        'Mayores · Masculino',
        'Libre · Mixto',
        'Dobles · U11 · Masculino',
        'Dobles · Mayores · Masculino',
      ],
    );

    const header = ['NUMBER', 'NOMBRE', 'LIGA', 'GÉNERO', 'IND', 'CATEG', 'LIBRE'];
    // A woman only in Mayores has no division in a men's tournament.
    const apart = await request('POST', `${id}/participantes/importar`, {
      rows: [header, ['1', 'Sofía', 'Club', 'F', 'X', 'Mayores', '']],
      dryRun: true,
    });
    assert.deepEqual(apart.data.errors, ['Sofía: el torneo no tiene rama femenino.']);

    const imported = await request('POST', `${id}/participantes/importar`, {
      rows: [
        header,
        ['1', 'Pedro', 'Club', 'M', 'X', 'Mayores', 'X'],
        // Her own category is Libre: she plays with the men.
        ['2', 'Ana', 'Club', 'F', 'X', 'LIBRE', ''],
        // A U11 may sign up for Libre (playing up, as in Mayores).
        ['3', 'Tomás', 'Club', 'M', 'X', 'U11', 'X'],
      ],
    });
    assert.equal(imported.status, 201);
    const { data } = await request('GET', id);
    assert.equal(categoryOf(data, 'Libre · Mixto')?.registered, 3);
    assert.equal(categoryOf(data, 'Mayores · Masculino')?.registered, 1);
    assert.equal(categoryOf(data, 'U11 · Masculino')?.registered, 1);

    // Libre isn't played in doubles: the pair goes to Mayores.
    const players = data.players as { id: string; name: string }[];
    const idOf = (name: string) => players.find((player) => player.name === name)?.id;
    const playerIds = [idOf('Pedro'), idOf('Tomás')];
    const inFree = await request('POST', `${id}/parejas`, {
      modality: 'Dobles',
      playerIds,
      category: 'Libre',
    });
    assert.equal(inFree.status, 400);
    assert.match(String(inFree.data.error), /Libre se juega solo en individual/);
    const pair = await request('POST', `${id}/parejas`, { modality: 'Dobles', playerIds });
    assert.equal(pair.status, 201);
    assert.equal((pair.data.added as { category: string }).category, 'Mayores');
  });

  it('a mano: las categorías que juega (la propia y mayores, nunca una menor)', async () => {
    const created = await request('POST', '', {
      ...wizard,
      name: 'Copa Varias',
      categories: ['U11', 'U13', 'U15', 'Mayores', 'Libre'],
      divisions: ['Mixto'],
    });
    const id = `/${String(created.data.id)}`;
    const add = (category: string, categories?: string[], name = 'Tomás') =>
      request('POST', `${id}/participantes`, {
        name,
        delegation: 'Club',
        ranking: null,
        category,
        ...(categories === undefined ? {} : { categories }),
      });
    // The ones sent: a U13 may play only up, into U15 and Libre (the own one goes when sent).
    const added = await add('U13', ['U15', 'Libre']);
    assert.equal(added.status, 201);
    const player = added.data.added as { id: string; categories: string[] };
    assert.deepEqual(player.categories, ['U15', 'Libre']);
    // None sent: the own one alone.
    const alone = await add('U13', undefined, 'Iván');
    assert.deepEqual((alone.data.added as { categories: string[] }).categories, ['U13']);
    // Nobody plays down, nor in a category the tournament doesn't have.
    const down = await add('U15', ['U13'], 'Bruno');
    assert.equal(down.status, 400);
    assert.match(String(down.data.error), /Bruno es de U15: no puede jugar U13/);
    const other = await add('U13', ['U17'], 'Bruno');
    assert.equal(other.status, 400);
    assert.match(String(other.data.error), /«U17» no es de este torneo/);

    const edit = (body: Record<string, unknown>) =>
      request('PUT', `${id}/participantes/${player.id}`, {
        name: 'Tomás',
        delegation: 'Club',
        ranking: null,
        bib: 1,
        ...body,
      });
    const categoriesOf = async () => {
      const { data } = await request('GET', id);
      return (data.players as { id: string; categories: string[] }[]).find(
        (candidate) => candidate.id === player.id,
      )?.categories;
    };
    // The categories sent are the ones played (the own one only if sent).
    assert.equal((await edit({ category: 'U13', categories: ['Mayores'] })).status, 200);
    assert.deepEqual(await categoriesOf(), ['Mayores']);
    assert.equal((await edit({ category: 'U13', categories: ['U13', 'Mayores'] })).status, 200);
    assert.deepEqual(await categoriesOf(), ['U13', 'Mayores']);
    assert.equal((await edit({ category: 'U15', categories: ['U13'] })).status, 400);
    // Not sent: moved up to U15 keeps Mayores; moved to Mayores, nothing younger stays.
    assert.equal((await edit({ category: 'U11', categories: ['U13', 'U15'] })).status, 200);
    assert.equal((await edit({ category: 'U15' })).status, 200);
    assert.deepEqual(await categoriesOf(), ['U15']);
    assert.equal((await edit({ category: 'U11', categories: ['U13', 'Mayores'] })).status, 200);
    assert.equal((await edit({ category: 'U15' })).status, 200);
    assert.deepEqual(await categoriesOf(), ['U15', 'Mayores']);
  });

  it('un grupo nuevo a mano: con jugadores de otros grupos o sin grupo, al final', async () => {
    const created = await request('POST', '', {
      ...wizard,
      name: 'Copa Grupo Nuevo',
      categories: ['U11'],
    });
    const id = `/${(created.data as { id: string }).id}`;
    const stage = `${id}${sub11}`;
    const names = ['Ana', 'Bea', 'Caro', 'Dani', 'Eva', 'Fer', 'Gabi', 'Hugo', 'Iris', 'Juan'];
    for (const name of names) {
      await request('POST', `${id}/participantes`, { name, delegation: 'Club', ranking: null });
    }
    interface Groups {
      groupStage: {
        groups: {
          name: string;
          players: { id: string }[];
          matches: { summary: { finished: boolean } }[];
        }[];
        withoutGroup: { id: string }[];
      };
    }
    const groupsOf = (data: Record<string, unknown>) =>
      (categoryOf(data, 'U11 · Mixto') as unknown as Groups).groupStage;
    // Not before the draw.
    assert.equal((await request('POST', `${stage}/grupos`, { playerIds: [] })).status, 409);

    // 10 players: two groups of 5, and a result in the first.
    await request('POST', `${stage}/grupos/sorteo`, { groupSize: 5 });
    await request('PUT', `${stage}/grupos/0/partidos/0/marcador`, { side: 0, value: 3 });
    await request('PUT', `${stage}/grupos/0/partidos/0/marcador`, { side: 1, value: 0 });
    // Registered after the draw: without a group.
    const late = await request('POST', `${id}/participantes`, {
      name: 'Kike',
      delegation: 'Club',
      ranking: null,
    });
    const before = groupsOf(late.data.view as Record<string, unknown>);
    assert.equal(before.groups.length, 2);
    assert.equal(before.withoutGroup.length, 1);
    const [first, second] = before.groups;
    const [newcomer] = before.withoutGroup;
    const lastOf = (group: { players: { id: string }[] }) => group.players.at(-1)?.id ?? '';

    const tooFew = await request('POST', `${stage}/grupos`, {
      playerIds: [lastOf(first), newcomer.id],
    });
    assert.equal(tooFew.status, 400);
    // A group left with fewer than 3: nothing changes.
    const emptied = await request('POST', `${stage}/grupos`, {
      playerIds: first.players.slice(0, 3).map((player) => player.id),
    });
    assert.equal(emptied.status, 400);
    assert.equal(emptied.data.error, 'El Grupo 1 quedaría con 2: un grupo necesita al menos 3.');

    const added = await request('POST', `${stage}/grupos`, {
      playerIds: [lastOf(first), lastOf(second), newcomer.id],
    });
    assert.equal(added.status, 201);
    const after = groupsOf(added.data);
    assert.deepEqual(
      after.groups.map((group) => [group.name, group.players.length]),
      [
        ['1', 4],
        ['2', 4],
        ['3', 3],
      ],
    );
    assert.deepEqual(
      after.groups[2]?.players.map((player) => player.id),
      [lastOf(first), lastOf(second), newcomer.id],
    );
    assert.deepEqual(after.withoutGroup, []);
    // The first group lost a player: its result no longer applies.
    assert.equal(
      after.groups[0]?.matches.some((match) => match.summary.finished),
      false,
    );
  });
});
describe('Sesión y dueño del torneo', () => {
  const send = (method: string, url: string, authorization?: string, data?: unknown) =>
    fetch(url, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(authorization ? { Authorization: authorization } : {}),
      },
      ...(data === undefined ? {} : { body: JSON.stringify(data) }),
    });

  it('inicia sesión solo con el correo y la contraseña correctos', async () => {
    const wrong = await send('POST', `${api}/sesion`, undefined, {
      email: OWNER.email,
      password: 'otra-clave',
    });
    assert.equal(wrong.status, 401);
    const unknown = await send('POST', `${api}/sesion`, undefined, {
      email: 'nadie@club.test',
      password: OWNER.password,
    });
    assert.equal(unknown.status, 401);

    // The email ignores case and spaces.
    const ok = await send('POST', `${api}/sesion`, undefined, {
      email: ' ANA@club.test ',
      password: OWNER.password,
    });
    assert.equal(ok.status, 200);
    const { token, user } = (await ok.json()) as { token: string; user: Json };
    assert.equal(user.name, 'Ana');
    assert.equal(user.passwordHash, undefined);

    const me = await send('GET', `${api}/sesion`, `Bearer ${token}`);
    assert.equal(((await me.json()) as Json).email, OWNER.email);

    // After logging out, the token no longer works.
    assert.equal((await send('DELETE', `${api}/sesion`, `Bearer ${token}`)).status, 204);
    assert.equal((await send('GET', `${api}/sesion`, `Bearer ${token}`)).status, 401);
  });

  it('sin sesión no se puede ver, crear ni cambiar ningún torneo', async () => {
    assert.equal((await send('GET', base)).status, 401);
    assert.equal((await send('GET', `${api}/torneos`)).status, 401);
    assert.equal((await send('POST', `${api}/torneos`, undefined, { name: 'X' })).status, 401);
    const added = await send('POST', `${base}/participantes`, undefined, { name: 'X' });
    assert.equal(added.status, 401);
    assert.equal((await send('DELETE', base, 'Bearer token-falso')).status, 401);
  });

  it('otro organizador no ve ni puede cambiar un torneo ajeno', async () => {
    const other = await logIn(OTHER);
    const list = (await (await send('GET', `${api}/torneos`, other)).json()) as Json[];
    assert.ok(list.every((tournament) => tournament.id !== 'open-nacional-2026'));
    // Answered as a tournament that doesn't exist: nobody learns which ids are taken.
    const seen = await send('GET', base, other);
    assert.equal(seen.status, 404);
    const missing = await send('GET', base.replace('open-nacional-2026', 'no-existe'), other);
    assert.deepEqual(await seen.json(), await missing.json());
    const own = (await (await send('GET', base, auth)).json()) as Json;
    const me = (await (await send('GET', `${api}/sesion`, auth)).json()) as Json;
    assert.equal(own.ownerId, me.id);

    const edit = await send('POST', `${base}/participantes`, other, { name: 'Intruso' });
    assert.equal(edit.status, 404);
    assert.equal((await send('DELETE', base, other)).status, 404);
  });
});

describe('Seguridad del servidor', () => {
  it('responde con cabeceras de seguridad y sin decir qué servidor usa', async () => {
    const response = await fetch(`${api}/health`);
    assert.equal(response.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(response.headers.get('x-frame-options'), 'DENY');
    assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
    assert.equal(response.headers.get('x-powered-by'), null);
  });

  it('CORS: el frontend puede usar todos los métodos de la API; otro origen, ninguno', async () => {
    const preflight = (origin: string) =>
      fetch(`${api}/cuenta`, {
        method: 'OPTIONS',
        headers: { Origin: origin, 'Access-Control-Request-Method': 'PATCH' },
      });
    // CORS_ORIGINS isn't set in the tests: the frontend in development.
    const allowed = await preflight('http://localhost:5173');
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://localhost:5173');
    const methods = allowed.headers.get('access-control-allow-methods')?.split(',') ?? [];
    for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE']) {
      assert.ok(methods.includes(method), method);
    }
    const other = await preflight('https://otro-sitio.test');
    assert.equal(other.headers.get('access-control-allow-origin'), null);
  });

  it('comprime las respuestas grandes con lo que acepte el navegador', async () => {
    const encoding = async (accepted: string, url = base) =>
      (
        await fetch(url, { headers: { Authorization: auth, 'Accept-Encoding': accepted } })
      ).headers.get('content-encoding');
    assert.equal(await encoding('br, gzip'), 'br');
    assert.equal(await encoding('gzip'), 'gzip');
    assert.equal(await encoding('identity'), null);
    // Small answers (under 1 KB) go as they are.
    assert.equal(await encoding('br, gzip', `${api}/health`), null);
  });

  it('fuera de la importación, un cuerpo de más de 1 MB se rechaza con 413', async () => {
    const response = await fetch(`${base}/participantes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: auth },
      body: JSON.stringify({ name: 'x'.repeat(1_200_000) }),
    });
    assert.equal(response.status, 413);
  });
});

describe('Mi perfil', () => {
  it('el resumen da lo mismo que sumar la vista de cada torneo', async () => {
    const mine = (await (
      await fetch(`${api}/torneos`, { headers: { Authorization: auth } })
    ).json()) as { id: string }[];
    // Every tournament the tests above made: single groups, doubles, brackets, rounds…
    assert.ok(mine.length > 3);
    const views = await inTransaction(db, async () => {
      const found = [];
      for (const { id } of mine) {
        await preloadTournament(id, false);
        const tournament = findTournament(id);
        assert.ok(tournament);
        found.push(tournamentView(tournament));
      }
      return found;
    });
    const competitions = views.flatMap((view) => view.categories);
    const expected = {
      tournaments: views.length,
      finished: views.filter(
        (view) =>
          view.categories.some((c) => c.groupStage) &&
          view.categories.every((c) => c.finished || c.registered === 0),
      ).length,
      players: views.reduce((sum, view) => sum + view.players.length, 0),
      matches: competitions.reduce(
        (sum, c) => sum + (c.groupStage?.played ?? 0) + (c.knockout?.played ?? 0),
        0,
      ),
    };
    assert.ok(expected.matches > 0);

    const response = await fetch(`${api}/cuenta`, { headers: { Authorization: auth } });
    const { summary } = (await response.json()) as { summary: Record<string, number> };
    const { sessions, ...totals } = summary;
    assert.ok(sessions >= 1);
    assert.deepEqual(totals, expected);
  });
});

describe('Topes por cuenta', () => {
  /** Beto owns no tournament: the caps are tried on his account. */
  let other = '';
  const tournaments = () => base.replace(/\/open-nacional-2026$/, '');
  async function create(name: string) {
    return fetch(tournaments(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: other },
      body: JSON.stringify({
        name,
        sport: 'Tenis de mesa',
        format: 'Grupos + eliminación',
        modalities: ['Individual'],
        categories: ['U13'],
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
        knockoutSetsPerMatch: 5,
        thirdPlaceMatch: true,
        pointsWin: 2,
        pointsLoss: 1,
        pointsWalkover: 0,
      }),
    });
  }

  before(async () => {
    other = await logIn(OTHER);
  });

  it('un torneo admite hasta 3000 participantes', async () => {
    const created = (await (await create('Torneo grande')).json()) as { id: string };
    const lines = Array.from({ length: 3001 }, (_, index) => `Jugador ${String(index)}, Club, M`);
    const response = await fetch(`${tournaments()}/${created.id}/participantes/importar`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: other },
      body: JSON.stringify({ text: `Nombre, Delegación, Género\n${lines.join('\n')}` }),
    });
    assert.equal(response.status, 400);
    assert.match(((await response.json()) as Json).error ?? '', /hasta 3000 participantes/);
  });

  it('una cuenta tiene hasta 200 torneos', async () => {
    // One was created above: 199 more reach the cap.
    for (let index = 1; index < 200; index++) {
      assert.equal((await create(`Torneo ${String(index)}`)).status, 201);
    }
    const over = await create('Uno de más');
    assert.equal(over.status, 400);
    assert.match(((await over.json()) as Json).error ?? '', /hasta 200 torneos/);
  });
});

describe('Eliminar torneo', () => {
  it('elimina el torneo', async () => {
    const removed = await fetch(base, { method: 'DELETE', headers: { Authorization: auth } });
    assert.equal(removed.status, 204);
    const gone = await fetch(base, { headers: { Authorization: auth } });
    assert.equal(gone.status, 404);
  });
});

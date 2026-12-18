// The leagues' registration files (the tournament's template, read by the frontend) through
// the API: players found by document, numbers local to each file, Individual (also only an
// older category), pairs in several categories, teams; several files at once and again.
// Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestApp, testDatabase } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@planilla.test', password: 'clave-de-ana' };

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
  bib: number;
  name: string;
  delegation: string;
  category: string | null;
  categories?: string[];
  document?: string;
  modalities: { individual: boolean };
}
interface ViewData {
  players: PlayerData[];
  pairs: { modality: string; category: string; members: PlayerData[] }[];
  teams: { category: string; members: PlayerData[] }[];
  categories: { name: string; registered: number }[];
}

const settings = {
  name: 'Planilla nacional',
  sport: 'Tenis de mesa',
  format: 'Grupos + eliminación',
  modalities: ['Individual', 'Dobles', 'Dobles mixtos', 'Equipos'],
  categories: ['U13', 'U15'],
  divisions: ['Masculino', 'Femenino'],
  startDate: '2026-12-20',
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

const player = (
  ref: number,
  name: string,
  gender: string,
  category: string,
  document: string | null,
  league = 'JERICÓ',
) => ({
  ref,
  row: ref + 1,
  document,
  name,
  league,
  code: league === 'JERICÓ' ? 'JER' : null,
  gender,
  ranking: null,
  category,
});
const entry = (competition: string, ...refs: number[]) => ({
  competition,
  refs,
  where: `${competition}, fila ${String(refs[0])}`,
});

const jerico = {
  name: 'jerico.xlsx',
  players: [
    player(1, 'Ana Ríos', 'F', 'U13', '1.001'),
    player(2, 'Bea Mora', 'F', 'U13', '1002'),
    player(3, 'Carlos Gil', 'M', 'U13', '1003'),
    player(4, 'Eva Paz', 'F', 'U13', '1004'),
    // In no modality: not imported (a notice).
    player(5, 'Fede Sol', 'M', 'U13', '1005'),
  ],
  entries: [
    entry('U13 · Femenino', 1),
    entry('U13 · Femenino', 2),
    // Ana plays up too; Carlos only plays up (not his own U13).
    entry('U15 · Femenino', 1),
    entry('U15 · Masculino', 3),
    // The same pair in two categories.
    entry('Dobles · U13 · Femenino', 1, 2),
    entry('Dobles · U15 · Femenino', 1, 2),
    entry('Mixtos · U13', 1, 3),
    entry('Equipos · U13 · Femenino', 1, 2, 4),
  ],
};

describe('Planillas de inscripción de las ligas', () => {
  const id = '/planilla-nacional';
  const url = `${id}/participantes/planilla`;
  let view: ViewData;
  const named = (name: string) => {
    const found = view.players.find((candidate) => candidate.name === name);
    assert.ok(found, `${name} no está inscrito`);
    return found;
  };
  const registered = (key: string) =>
    view.categories.find((competition) => competition.name === key)?.registered;

  it('vista previa: cuenta lo que haría, sin guardar nada', async () => {
    assert.equal((await request('POST', '', settings)).status, 201);
    const preview = await request('POST', url, { files: [jerico], dryRun: true });
    assert.equal(preview.status, 200);
    assert.deepEqual(preview.data.errors, []);
    assert.equal(preview.data.added, 4);
    assert.equal(preview.data.individual, 4);
    assert.equal(preview.data.pairs, 3);
    assert.equal(preview.data.teams, 1);
    assert.deepEqual(preview.data.notices, [
      'Un jugador de la hoja Jugadores no está en ninguna modalidad y no se importa: Nº 5 Fede Sol.',
    ]);
    const nothing = (await request('GET', id)).data as unknown as ViewData;
    assert.equal(nothing.players.length, 0);
  });

  it('importa jugadores, individual, parejas en varias categorías y equipos', async () => {
    const imported = await request('POST', url, { files: [jerico] });
    assert.equal(imported.status, 201);
    view = imported.data.view as ViewData;
    assert.deepEqual(view.players.map((p) => p.name).toSorted(), [
      'Ana Ríos',
      'Bea Mora',
      'Carlos Gil',
      'Eva Paz',
    ]);
    // The document as kept (without dots); the Nr. given by the app.
    assert.equal(named('Ana Ríos').document, '1001');
    assert.deepEqual(
      view.players.map((p) => p.bib).toSorted((a, b) => a - b),
      [1, 2, 3, 4],
    );
    assert.deepEqual(named('Ana Ríos').categories, ['U13', 'U15']);
    // Carlos only plays up: in U15, not in U13.
    assert.deepEqual(named('Carlos Gil').categories, ['U15']);
    assert.equal(registered('U13 · Masculino'), 0);
    assert.equal(registered('U15 · Masculino'), 1);
    // Eva plays only the team: no Individual.
    assert.equal(named('Eva Paz').modalities.individual, false);
    assert.equal(registered('U13 · Femenino'), 2);
    assert.equal(registered('Dobles · U13 · Femenino'), 1);
    assert.equal(registered('Dobles · U15 · Femenino'), 1);
    assert.equal(registered('Mixtos · U13'), 1);
    assert.equal(registered('Equipos · U13 · Femenino'), 1);
  });

  it('la misma planilla otra vez no repite nada; otra liga suma y encuentra por documento', async () => {
    const again = await request('POST', url, { files: [jerico], dryRun: true });
    assert.equal(again.data.added, 0);
    assert.equal(again.data.existing, 8);
    assert.equal((await request('POST', url, { files: [jerico] })).status, 400);

    // Another league's file: its own numbers (1, 2…). Ana (same document, other spelling)
    // is the same player: she gets the mixed pair of U15.
    const amaga = {
      name: 'amaga.xlsx',
      players: [
        player(1, 'Gus Lara', 'M', 'U15', '2001', 'AMAGÁ'),
        player(2, 'ANA RIOS', 'F', 'U13', '1001', 'AMAGÁ'),
      ],
      entries: [entry('U15 · Masculino', 1), entry('Mixtos · U15', 1, 2)],
    };
    const both = await request('POST', url, { files: [jerico, amaga] });
    assert.equal(both.status, 201);
    assert.equal(both.data.added, 1);
    assert.equal(both.data.updated, 1);
    assert.equal(both.data.existing, 8);
    view = both.data.view as ViewData;
    assert.equal(view.players.length, 5);
    assert.equal(named('Gus Lara').bib, 5);
    assert.equal(registered('Mixtos · U15'), 1);
  });

  it('cada problema dice dónde está, y nada se importa', async () => {
    const wrong = {
      name: 'errores.xlsx',
      players: [
        player(1, 'Hugo Paz', 'M', 'U15', '3001'),
        player(2, '', 'F', 'U13', null),
        player(3, 'Inés Vera', 'F', 'U15', '3003'),
        // The document of another registered player.
        player(4, 'Otra Ana', 'F', 'U13', '1001'),
      ],
      entries: [
        entry('U13 · Masculino', 1),
        entry('U13 · Femenino', 2),
        entry('U13 · Femenino', 9),
        entry('Dobles · U15 · Femenino', 3),
        entry('Dobles · U13 · Femenino', 4, 3),
      ],
    };
    const preview = await request('POST', url, { files: [wrong], dryRun: true });
    assert.deepEqual(preview.data.errors, [
      'U13 · Masculino, fila 1: Hugo Paz es U15: no puede jugar U13 (nadie juega en una categoría menor que la suya).',
      'Jugadores, fila 3: falta el nombre del Nº 2.',
      'U13 · Femenino, fila 9: el Nº 9 no está en la hoja Jugadores.',
      'Dobles · U15 · Femenino, fila 3: Falta el otro jugador de la pareja (cada pareja son dos filas).',
      'Dobles · U13 · Femenino, fila 4: Inés Vera es U15: la pareja no puede jugar U13 (nadie juega en una categoría menor que la suya).',
    ]);
    const refused = await request('POST', url, { files: [wrong] });
    assert.equal(refused.status, 400);
    const now = (await request('GET', id)).data as unknown as ViewData;
    assert.equal(now.players.length, 5);
  });

  it('a mano: el documento se guarda limpio y no se repite; puede jugar solo una mayor', async () => {
    const added = await request('POST', `${id}/participantes`, {
      name: 'Juan Paz',
      delegation: 'JERICÓ',
      ranking: null,
      gender: 'M',
      category: 'U13',
      categories: ['U15'],
      document: '40.111-2',
    });
    assert.equal(added.status, 201);
    const juan = added.data.added as PlayerData;
    assert.equal(juan.document, '401112');
    assert.deepEqual(juan.categories, ['U15']);
    const twice = await request('POST', `${id}/participantes`, {
      name: 'Otro Juan',
      delegation: 'JERICÓ',
      ranking: null,
      gender: 'M',
      category: 'U13',
      document: '401112',
    });
    assert.equal(twice.status, 409);
    assert.match(String(twice.data.error), /El documento 401112 ya es de Juan Paz/);
  });
});

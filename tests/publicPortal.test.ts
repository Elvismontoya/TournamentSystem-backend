// The tournament's public page (the QR) through the API: the organizer makes, renews and takes
// away its link; with it anyone reads the tournament and the live scoreboards without a
// session, and never what only the organizer sees. Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestApp, testDatabase } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@publico.test', password: 'clave-de-ana' };
const OTHER = { name: 'Beto', email: 'beto@publico.test', password: 'clave-de-beto' };

let api = '';
let auth = '';
let otherAuth = '';
let close: () => Promise<void> = () => Promise.resolve();

async function login(account: typeof OWNER): Promise<string> {
  const response = await fetch(`${api}/sesion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(account),
  });
  return `Bearer ${((await response.json()) as { token: string }).token}`;
}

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
});
after(async () => {
  await close();
});

async function call(method: string, path: string, data?: unknown, as = auth) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(as ? { Authorization: as } : {}) },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const text = await response.text();
  return { status: response.status, text, data: JSON.parse(text) as Record<string, unknown> };
}

describe('Página pública del torneo (QR)', () => {
  const slug = '/torneos/abierto-publico';
  let code = '';

  it('solo el organizador crea el enlace; sin enlace, el torneo no es público', async () => {
    const created = await call('POST', '/torneos', {
      name: 'Abierto público',
      sport: 'Tenis de mesa',
      format: 'Grupos + eliminación',
      modalities: ['Individual'],
      categories: ['U15'],
      divisions: ['Masculino'],
      startDate: '2099-01-10',
      endDate: null,
      location: 'Coliseo',
      tables: 2,
      defaultGroupSize: 3,
      seeded: true,
      setsPerMatch: 5,
      knockoutSetsPerMatch: 5,
      pointsWin: 2,
      pointsLoss: 1,
      pointsWalkover: 0,
    });
    assert.equal(created.status, 201);
    const added = await call('POST', `${slug}/participantes`, {
      name: 'Luis Campos',
      delegation: 'Club Norte',
      ranking: 900,
      gender: 'M',
      category: 'U15',
      document: '1.023.456',
    });
    assert.equal(added.status, 201);

    assert.deepEqual((await call('GET', `${slug}/publico`)).data, { code: null });
    // Another account can't make it.
    assert.equal((await call('POST', `${slug}/publico`, undefined, otherAuth)).status, 404);
    const made = await call('POST', `${slug}/publico`);
    assert.equal(made.status, 200);
    code = String(made.data.code);
    assert.match(code, /^[A-Za-z0-9_-]{16,}$/);
  });

  it('el listado público muestra solo los torneos con enlace', async () => {
    const list = await call('GET', '/publico', undefined, '');
    assert.equal(list.status, 200);
    const tournaments = list.data as unknown as {
      code: string;
      name: string;
      sport: string;
      categories: string[];
      modalities: string[];
      registered: number;
      location: string;
      finished: boolean;
    }[];
    assert.deepEqual(
      tournaments.map((entry) => [entry.code, entry.name]),
      [[code, 'Abierto público']],
    );
    assert.equal(tournaments[0]?.sport, 'Tenis de mesa');
    assert.deepEqual(tournaments[0]?.categories, ['U15']);
    assert.deepEqual(tournaments[0]?.modalities, ['Individual']);
    assert.equal(tournaments[0]?.registered, 1);
    assert.equal(tournaments[0]?.location, 'Coliseo');
    assert.equal(tournaments[0]?.finished, false);
  });

  it('con el enlace se lee el torneo sin sesión, sin documentos ni dueño', async () => {
    const page = await call('GET', `/publico/${code}`, undefined, '');
    assert.equal(page.status, 200);
    assert.equal(page.data.name, 'Abierto público');
    const players = page.data.players as { name: string; document?: string }[];
    assert.deepEqual(
      players.map((player) => player.name),
      ['Luis Campos'],
    );
    assert.equal(page.text.includes('document'), false);
    // Nor its internal id (the organizer's routes go by it).
    assert.equal('id' in page.data, false);
    assert.equal(page.text.includes('1023456'), false);
    assert.equal('ownerId' in page.data, false);
    assert.ok(Array.isArray(page.data.categories));
  });

  it('las tarjetas se ven sin la razón del árbitro', async () => {
    for (const name of ['Mario Díaz', 'Pablo Ruiz']) {
      const added = await call('POST', `${slug}/participantes`, {
        name,
        delegation: 'Club Sur',
        ranking: null,
        gender: 'M',
        category: 'U15',
      });
      assert.equal(added.status, 201);
    }
    const view = await call('GET', slug);
    const category = (view.data.categories as { name: string }[])[0]?.name ?? '';
    const stage = `${slug}/categorias/${encodeURIComponent(category)}`;
    assert.equal((await call('POST', `${stage}/grupos/sorteo`, { groupSize: 3 })).status, 200);
    const given = await call('PUT', `${stage}/tarjetas`, {
      phase: 'groups',
      groupIndex: 0,
      matchIndex: 0,
      side: 0,
      cards: [{ card: 'A', reason: 'Lanzó la raqueta' }, 'TO'],
    });
    assert.equal(given.status, 200);

    const page = await call('GET', `/publico/${code}`, undefined, '');
    assert.equal(page.text.includes('Lanzó la raqueta'), false);
    const groups =
      (
        page.data.categories as {
          groupStage: { groups: { matches: { cards: unknown[][] }[] }[] };
        }[]
      ).at(0)?.groupStage.groups ?? [];
    assert.deepEqual(groups.at(0)?.matches.at(0)?.cards.at(0), [
      { card: 'A', reason: null },
      { card: 'TO', reason: null },
    ]);
  });

  it('los marcadores en vivo, sin el enlace del árbitro', async () => {
    assert.deepEqual((await call('GET', `/publico/${code}/mesas`, undefined, '')).data, []);
    assert.equal((await call('PUT', `/transmision/abierto-publico/mesas/1`)).status, 200);
    const boards = await call('GET', `/publico/${code}/mesas`, undefined, '');
    const list = boards.data as unknown as { table: number; code: string; refereeCode: null }[];
    assert.equal(list.length, 1);
    assert.equal(list[0]?.table, 1);
    assert.equal(list[0]?.refereeCode, null);
  });

  it('renovado, el enlace anterior deja de servir; quitado, ninguno', async () => {
    const renewed = await call('POST', `${slug}/publico`);
    const fresh = String(renewed.data.code);
    assert.notEqual(fresh, code);
    const gone = await call('GET', `/publico/${code}`, undefined, '');
    assert.equal(gone.status, 404);
    assert.match(String(gone.data.error), /ya no está activo/);
    assert.equal((await call('GET', `/publico/${fresh}`, undefined, '')).status, 200);

    assert.deepEqual((await call('DELETE', `${slug}/publico`)).data, { code: null });
    assert.equal((await call('GET', `/publico/${fresh}`, undefined, '')).status, 404);
    assert.equal((await call('GET', `/publico/${fresh}/mesas`, undefined, '')).status, 404);
    // Not public any more: not listed.
    assert.deepEqual((await call('GET', '/publico', undefined, '')).data, []);
  });
});

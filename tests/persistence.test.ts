// Storage tests on a real PostgreSQL (PGlite: PostgreSQL running inside Node, in memory). The
// API changes data, then the app is started again on the same database and everything must be
// as it was: the relational tables keep the whole tournament.
// Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { inTransaction } from '../src/db/context.ts';
import { pgliteDatabase, type Database } from '../src/db/database.ts';
import { migrate, MIGRATIONS } from '../src/db/migrations.ts';
import { cleanExpired, migrationClient } from '../src/db/setup.ts';
import { findSession, saveSession } from '../src/repositories/session.repository.ts';
import { startTestApp, testDatabase, type TestApp } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };
const EXAMPLE = '/torneos/open-nacional-2026';
const STAGE = `${EXAMPLE}/categorias/${encodeURIComponent('Mayores · Masculino')}`;

let db: Database;
let app: TestApp;

type Json = Record<string, unknown>;

async function call(method: string, path: string, token: string | null, body?: unknown) {
  const response = await fetch(`${app.api}${path}`, {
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

async function logIn(): Promise<string> {
  const login = await call('POST', '/sesion', null, {
    email: OWNER.email,
    password: OWNER.password,
  });
  return String(login.data.token);
}

/** Rows of a query, straight from the database. */
const rows = <Row = Json>(text: string, params?: unknown[]) =>
  db.transaction((sql) => sql.query<Row>(text, params));

/** Starts the app again on the same database, as after a restart. */
async function restart(): Promise<void> {
  await app.stop();
  app = await startTestApp(db);
}

const NEW_TOURNAMENT = {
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
};

interface View {
  players: { id: string; name: string; delegation: string; delegationCode: string | null }[];
  categories: {
    groupStage: { groups: { players: { id: string; name: string }[] }[] } | null;
    knockout: unknown;
  }[];
}

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([OWNER]);
  db = await testDatabase();
  app = await startTestApp(db);
});
after(async () => {
  await app.stop();
  await db.close();
});

/** Plays every group match of the example tournament 3-0 (points per set). */
async function playGroups(token: string, view: View): Promise<void> {
  const groups = view.categories[0]?.groupStage?.groups ?? [];
  const sizes = groups.map((group) => group.players.length);
  for (const [groupIndex, size] of sizes.entries()) {
    const matches = size === 3 ? 3 : size === 4 ? 6 : (size * (size - 1)) / 2;
    for (let matchIndex = 0; matchIndex < matches; matchIndex++) {
      for (let set = 0; set < 3; set++) {
        const path = `${STAGE}/grupos/${String(groupIndex)}/partidos/${String(matchIndex)}/sets/${String(set)}`;
        await call('PUT', path, token, { side: 0, value: 11 });
        await call('PUT', path, token, { side: 1, value: 5 + groupIndex });
      }
    }
  }
}

describe('Datos guardados en PostgreSQL', () => {
  it('todo el torneo sigue igual después de reiniciar', async () => {
    const users = await rows<{ email: string; password_hash: string }>(
      'SELECT email, password_hash FROM usuarios',
    );
    assert.deepEqual(
      users.map((row) => row.email),
      [OWNER.email],
    );
    assert.ok(!users[0]?.password_hash.includes(OWNER.password));

    const token = await logIn();
    // Groups, results, a tie-break-free table, the bracket, a schedule, cards and the program.
    const drawn = await call('POST', `${STAGE}/grupos/sorteo`, token, { groupSize: 4 });
    assert.equal(drawn.status, 200, JSON.stringify(drawn.data));
    await playGroups(token, drawn.data as unknown as View);
    const bracket = await call('POST', `${STAGE}/llaves/sorteo`, token);
    assert.equal(bracket.status, 200, JSON.stringify(bracket.data));
    const knockoutSet = `${STAGE}/llaves/rondas/0/partidos/0/sets/0`;
    assert.equal((await call('PUT', knockoutSet, token, { side: 0, value: 11 })).status, 200);
    const scheduled = await call('PUT', `${STAGE}/programacion`, token, {
      phase: 'groups',
      groupIndex: 0,
      matchIndex: 1,
      date: '2026-11-15',
      time: '09:30',
      table: 3,
    });
    assert.equal(scheduled.status, 200, JSON.stringify(scheduled.data));
    const carded = await call('PUT', `${STAGE}/tarjetas`, token, {
      phase: 'knockout',
      round: 0,
      matchIndex: 0,
      side: 1,
      cards: [{ card: 'A', reason: 'Lanzó la raqueta' }, 'TO'],
    });
    assert.equal(carded.status, 200, JSON.stringify(carded.data));
    const program = await call('PUT', `${STAGE}/programacion/grilla`, token, {
      code: 'im',
      program: {
        minutes: { match: 25, group: 70 },
        days: [
          {
            id: 'd1',
            date: '2026-11-15',
            rows: [
              {
                id: 'r1',
                start: '09:00',
                end: null,
                pause: null,
                cells: {
                  '1': { kind: 'group', competition: 'Mayores · Masculino', groupIndex: 0 },
                  '2': {
                    kind: 'match',
                    competition: 'Mayores · Masculino',
                    groupIndex: 1,
                    matchIndex: 2,
                  },
                },
              },
              { id: 'r2', start: '12:00', end: '13:00', pause: 'ALMUERZO', cells: {} },
              {
                id: 'r3',
                start: '13:00',
                end: null,
                pause: null,
                cells: { '1': { kind: 'round', competition: 'Mayores · Masculino', players: 8 } },
              },
            ],
          },
        ],
      },
    });
    assert.equal(program.status, 200, JSON.stringify(program.data));
    const created = await call('POST', '/torneos', token, NEW_TOURNAMENT);
    assert.equal(created.status, 201, JSON.stringify(created.data));

    const before = await call('GET', EXAMPLE, token);
    // Only the token's hash is in the database.
    const sessions = await rows<{ token_hash: string }>('SELECT token_hash FROM sesiones');
    assert.ok(sessions.length > 0);
    assert.ok(sessions.every((session) => session.token_hash !== token));

    await restart();
    const mine = await call('GET', '/torneos', token);
    assert.equal(mine.status, 200, 'la sesión sigue abierta');
    const names = (mine.data as unknown as { name: string }[]).map((entry) => entry.name);
    assert.deepEqual(names, ['Open Nacional 2026', 'Copa guardada']);
    const reloaded = await call('GET', EXAMPLE, token);
    assert.deepEqual(reloaded.data, before.data, 'el torneo leído de las tablas es el mismo');

    // A player edited after the restart changes in its group too (the same player).
    const view = reloaded.data as unknown as View;
    const first = view.categories[0]?.groupStage?.groups[0]?.players[0];
    const player = view.players.find((entry) => entry.id === first?.id);
    assert.ok(first && player);
    const edited = await call('PUT', `${EXAMPLE}/participantes/${first.id}`, token, {
      ...player,
      name: 'Nombre Cambiado',
    });
    assert.equal(edited.status, 200, JSON.stringify(edited.data));
    const group = (edited.data as unknown as View).categories[0]?.groupStage?.groups[0];
    assert.equal(group?.players.find((entry) => entry.id === first.id)?.name, 'Nombre Cambiado');

    // Logging out removes the session from the database.
    await call('DELETE', '/sesion', token);
    assert.equal((await call('GET', '/torneos', token)).status, 401);
  });

  it('cada partido queda en su tabla con su Match ID, estado y ganador', async () => {
    const matches = await rows<{ fase: string; numero: number; estado: string }>(
      `SELECT p.fase, p.numero, p.estado FROM partidos p
       JOIN competencias c ON c.id = p.competencia_id
       JOIN torneos t ON t.id = c.torneo_id WHERE t.slug = 'open-nacional-2026'
       ORDER BY p.numero`,
    );
    const groupMatches = matches.filter((match) => match.fase === 'grupo');
    assert.equal(groupMatches.length, 24, '4 grupos de 4: 6 partidos cada uno');
    assert.ok(groupMatches.every((match) => match.estado === 'terminado'));
    assert.deepEqual(
      matches.map((match) => match.numero),
      matches.map((_, index) => index + 1),
      'Match IDs seguidos: primero los grupos, luego las llaves',
    );
    assert.equal(matches.filter((match) => match.fase === 'llave').length, 7, 'cuadro de 8');
    const events = await rows<{ accion: string }>(
      "SELECT DISTINCT accion FROM eventos WHERE entidad = 'partido'",
    );
    assert.deepEqual(events.map((event) => event.accion).toSorted(), [
      'horario',
      'resultado',
      'tarjetas',
    ]);
  });

  it('una delegación escrita distinto es la misma, con un solo código', async () => {
    const token = await logIn();
    const added = await call('POST', `${EXAMPLE}/participantes`, token, {
      name: 'Nuevo Jugador',
      delegation: '  club   UNIVERSITARIO ',
      ranking: 100,
      gender: 'M',
    });
    assert.equal(added.status, 201, JSON.stringify(added.data));
    const view = (added.data as { view?: View }).view ?? (added.data as unknown as View);
    const player = view.players.find((entry) => entry.name === 'Nuevo Jugador');
    assert.equal(player?.delegation, 'Club Universitario');
    assert.equal(player.delegationCode, 'CUN');
    const delegations = await rows<{ n: number }>(
      "SELECT count(*)::int AS n FROM delegaciones WHERE clave = 'club universitario'",
    );
    assert.equal(delegations[0]?.n, 1);
  });

  it('una petición con error no deja nada a medias', async () => {
    const token = await logIn();
    const count = async () =>
      (await rows<{ n: number }>('SELECT count(*)::int AS n FROM inscripciones'))[0]?.n;
    const before = await count();
    const refused = await call('POST', `${EXAMPLE}/participantes`, token, {
      name: 'Sin género',
      delegation: 'Club',
      ranking: null,
    });
    assert.equal(refused.status, 400);
    assert.equal(await count(), before);
  });

  it('dos cambios a la vez sobre el mismo torneo se guardan los dos', async () => {
    const token = await logIn();
    const view = (await call('GET', EXAMPLE, token)).data as unknown as View;
    const a = view.players.at(0);
    const b = view.players.at(1);
    assert.ok(a && b);
    const rename = (player: View['players'][number], name: string) =>
      call('PUT', `${EXAMPLE}/participantes/${player.id}`, token, { ...player, name });
    const results = await Promise.all([
      rename(a, 'Primero A La Vez'),
      rename(b, 'Segundo A La Vez'),
    ]);
    assert.deepEqual(
      results.map((result) => result.status),
      [200, 200],
    );
    const names = await rows<{ nombre: string }>(
      "SELECT nombre FROM inscripciones WHERE nombre LIKE '%A La Vez' ORDER BY nombre",
    );
    assert.deepEqual(
      names.map((row) => row.nombre),
      ['Primero A La Vez', 'Segundo A La Vez'],
    );
  });

  it('borrar un torneo borra todas sus filas y queda en la auditoría', async () => {
    const token = await logIn();
    const deleted = await call('DELETE', '/torneos/copa-guardada', token);
    assert.equal(deleted.status, 204);
    const left = await rows("SELECT 1 FROM torneos WHERE slug = 'copa-guardada'");
    assert.equal(left.length, 0);
    const event = await rows("SELECT 1 FROM eventos WHERE accion = 'borrado'");
    assert.equal(event.length, 1);
  });
});

describe('Esquema y mantenimiento', () => {
  it('todas las tablas tienen RLS: la API pública de Supabase no las ve', async () => {
    const tables = await rows<{ tablename: string; rowsecurity: boolean }>(
      'SELECT tablename, rowsecurity FROM pg_tables WHERE schemaname = current_schema()',
    );
    assert.ok(tables.length >= 20);
    for (const table of tables) assert.ok(table.rowsecurity, `${table.tablename} sin RLS`);
  });

  it('las migraciones quedan registradas y no se repiten', async () => {
    const recorded = await rows<{ version: number }>(
      'SELECT version FROM schema_migrations ORDER BY version',
    );
    assert.deepEqual(
      recorded.map((row) => row.version),
      MIGRATIONS.map((migration) => migration.version),
    );
    assert.deepEqual(await migrate(migrationClient(db)), [], 'una base al día no cambia');
  });

  it('una migración que falla no deja nada a medias', async () => {
    const fresh = pgliteDatabase(new PGlite());
    try {
      await assert.rejects(
        migrate(migrationClient(fresh), [
          {
            version: 1,
            name: 'rota',
            sql: 'CREATE TABLE a (x INTEGER); SELECT * FROM tabla_que_no_existe;',
          },
        ]),
        /No se pudo aplicar la migración 1/,
      );
      const tables = await fresh.transaction((sql) =>
        sql.query("SELECT 1 FROM pg_tables WHERE tablename = 'a'"),
      );
      assert.equal(tables.length, 0, 'la tabla creada antes del error no queda');
    } finally {
      await fresh.close();
    }
  });

  it('la base rechaza datos que no cumplen sus reglas', async () => {
    await assert.rejects(
      rows(
        "INSERT INTO usuarios (nombre, email, password_hash) VALUES ('Bea', 'Bea@club.test', 'x')",
      ),
      /usuarios_email_check/,
    );
    await assert.rejects(
      rows("INSERT INTO usuarios (nombre, email, password_hash) VALUES ('', 'bea@club.test', 'x')"),
      /usuarios_nombre_check/,
    );
    await assert.rejects(
      rows(
        "UPDATE torneos SET puntos_victoria = 0, puntos_derrota = 1 WHERE slug = 'open-nacional-2026'",
      ),
      /check/,
    );
  });

  it('la limpieza borra las sesiones y los contadores de intentos vencidos', async () => {
    const [user] = await rows<{ id: string }>('SELECT id FROM usuarios LIMIT 1');
    assert.ok(user);
    const expired = 'a'.repeat(64);
    const valid = 'b'.repeat(64);
    await inTransaction(db, async () => {
      await saveSession({ tokenHash: expired, userId: user.id, expires: Date.now() - 1000 });
      await saveSession({ tokenHash: valid, userId: user.id, expires: Date.now() + 60_000 });
    });
    await rows(
      `INSERT INTO intentos (clave, cantidad, reinicia) VALUES
         ($1, 3, now() - interval '1 minute'), ($2, 3, now() + interval '1 hour')`,
      [expired, valid],
    );
    await cleanExpired(db);
    const [gone, kept] = await inTransaction(db, () =>
      Promise.all([findSession(expired), findSession(valid)]),
    );
    assert.equal(gone, undefined);
    assert.ok(kept);
    const attempts = await rows<{ clave: string }>(
      'SELECT clave FROM intentos WHERE clave = ANY($1)',
      [[expired, valid]],
    );
    assert.deepEqual(
      attempts.map((row) => row.clave),
      [valid],
    );
  });
});

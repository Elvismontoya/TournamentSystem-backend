// Roles and subscriptions through the API: a new account is a «visor» (it can't create
// tournaments), the superuser (set in the database) activates subscriptions by hand, a renewal
// runs on from where the last one ends, and once a subscription ends its tournaments are read
// only (their public page stays; the superuser can still change them). The migration keeps the
// accounts that had tournaments as organizers. Run with: npm test

import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { after, before, describe, it } from 'node:test';
import { pgliteDatabase, type Database } from '../src/db/database.ts';
import { migrate, MIGRATIONS } from '../src/db/migrations.ts';
import { migrationClient } from '../src/db/setup.ts';
import type { Mail } from '../src/services/mail.service.ts';
import { startTestApp } from './testApp.ts';

const FIXED = { name: 'Fija', email: 'fija@roles.test', password: 'clave-fija-1' };
const BOSS = { name: 'Dueña', email: 'duena@roles.test', password: 'clave-duena-1' };
const NEW = { name: 'Nueva', email: 'nueva@roles.test', password: 'clave-nueva-1' };

let api = '';
let db: Database;
let outbox: Mail[] = [];
let close: () => Promise<void> = () => Promise.resolve();

async function call(method: string, path: string, data?: unknown, token = '') {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    data: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

async function login(account: { email: string; password: string }): Promise<string> {
  const { data } = await call('POST', '/sesion', account);
  return String(data.token);
}

/** Signs up an account (from the form), logged in at once: returns its session's token. */
async function signUp(account: typeof NEW): Promise<string> {
  const created = await call('POST', '/cuenta/registro', { ...account, acceptTerms: true });
  assert.equal(created.status, 201);
  return String(created.data.token);
}

const SETTINGS = {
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
};

const DAY = 24 * 60 * 60 * 1000;
const daysFromNow = (iso: unknown) => (Date.parse(String(iso)) - Date.now()) / DAY;

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([FIXED, BOSS]);
  process.env.APP_URL = 'http://app.test';
  ({ outbox } = await import('../src/services/mail.service.ts'));
  const app = await startTestApp();
  api = app.api;
  db = app.db;
  // The superuser is set only in the database.
  await db.transaction((sql) =>
    sql.query('UPDATE usuarios SET superusuario = true WHERE email = $1', [BOSS.email]),
  );
  close = async () => {
    await app.stop();
    await app.db.close();
  };
});
after(async () => {
  await close();
});

describe('Roles y suscripciones', () => {
  let visor = '';
  let boss = '';
  let visorId = '';
  const slug = '/torneos/torneo-de-nueva';
  let publicCode = '';

  it('una cuenta fija es organizadora (suscripción sin vencimiento)', async () => {
    const { data } = await call('GET', '/sesion', undefined, await login(FIXED));
    assert.equal(data.role, 'organizador');
    const subscription = data.subscription as { plan: string; until: unknown; origin: string };
    assert.deepEqual(
      [subscription.plan, subscription.until, subscription.origin],
      ['sin_vencimiento', null, 'inicial'],
    );
  });

  it('una cuenta nueva es visor y no puede crear torneos', async () => {
    visor = await signUp(NEW);
    const me = await call('GET', '/sesion', undefined, visor);
    assert.equal(me.data.role, 'visor');
    assert.equal(me.data.subscription, null);
    visorId = String(me.data.id);

    const created = await call('POST', '/torneos', { ...SETTINGS, name: 'Torneo de Nueva' }, visor);
    assert.equal(created.status, 403);
    assert.equal(created.data.code, 'sin-suscripcion');
    // «Mis torneos» still answers (empty).
    assert.deepEqual((await call('GET', '/torneos', undefined, visor)).data, []);
  });

  it('solo el superusuario entra al panel', async () => {
    boss = await login(BOSS);
    assert.equal((await call('GET', '/sesion', undefined, boss)).data.role, 'superusuario');
    assert.equal((await call('GET', '/admin', undefined, visor)).status, 404);
    assert.equal((await call('GET', '/admin', undefined, await login(FIXED))).status, 404);
    assert.equal((await call('GET', '/admin')).status, 401);

    const totals = await call('GET', '/admin', undefined, boss);
    assert.equal(totals.status, 200);
    assert.deepEqual(
      [totals.data.accounts, totals.data.visors, totals.data.organizers, totals.data.superusers],
      [3, 1, 1, 1],
    );

    const visors = await call('GET', '/admin/cuentas?rol=visor', undefined, boss);
    const items = visors.data.items as { email: string; role: string }[];
    assert.deepEqual(
      items.map((item) => [item.email, item.role]),
      [[NEW.email, 'visor']],
    );
    const found = await call('GET', '/admin/cuentas?buscar=FIJA', undefined, boss);
    assert.deepEqual(
      (found.data.items as { email: string }[]).map((item) => item.email),
      [FIXED.email],
    );
    // Wildcards are taken literally.
    assert.equal((await call('GET', '/admin/cuentas?buscar=%25', undefined, boss)).data.total, 0);
    assert.equal((await call('GET', '/admin/cuentas?rol=jefe', undefined, boss)).status, 400);
  });

  it('el superusuario activa una suscripción a mano; renovarla suma desde donde termina', async () => {
    const activated = await call(
      'POST',
      `/admin/cuentas/${visorId}/suscripcion`,
      { plan: 'mensual' },
      boss,
    );
    assert.equal(activated.status, 200);
    assert.equal(activated.data.role, 'organizador');
    const first = activated.data.subscription as { plan: string; until: string; origin: string };
    assert.deepEqual([first.plan, first.origin], ['mensual', 'manual']);
    assert.ok(daysFromNow(first.until) > 27 && daysFromNow(first.until) < 32);

    const renewed = await call(
      'POST',
      `/admin/cuentas/${visorId}/suscripcion`,
      { plan: 'mensual' },
      boss,
    );
    const second = renewed.data.subscription as { until: string };
    assert.ok(daysFromNow(second.until) > 56 && daysFromNow(second.until) < 63);

    // The same session sees its new role.
    assert.equal((await call('GET', '/sesion', undefined, visor)).data.role, 'organizador');
    assert.equal(
      (await call('POST', `/admin/cuentas/${visorId}/suscripcion`, { plan: 'gratis' }, boss))
        .status,
      400,
    );
    assert.equal(
      (await call('POST', '/admin/cuentas/no-existe/suscripcion', { plan: 'anual' }, boss)).status,
      404,
    );
  });

  it('con suscripción pero sin confirmar el correo no crea torneos; confirmado, sí', async () => {
    const early = await call('POST', '/torneos', { ...SETTINGS, name: 'Torneo de Nueva' }, visor);
    assert.equal(early.status, 403);
    assert.equal(early.data.code, 'correo-sin-confirmar');
    assert.equal((await call('GET', '/sesion', undefined, visor)).data.verified, false);

    // The link sent when signing up.
    const mail = outbox.findLast((entry) => entry.to === NEW.email);
    const link = mail && /\/verificar\?token=([0-9a-f]+)/.exec(mail.text)?.[1];
    assert.ok(link);
    assert.equal((await call('POST', '/cuenta/verificar', { token: link })).status, 200);
    assert.equal((await call('GET', '/sesion', undefined, visor)).data.verified, true);
  });

  it('con suscripción crea su torneo y su enlace público', async () => {
    const created = await call('POST', '/torneos', { ...SETTINGS, name: 'Torneo de Nueva' }, visor);
    assert.equal(created.status, 201);
    const made = await call('POST', `${slug}/publico`, undefined, visor);
    assert.equal(made.status, 200);
    publicCode = String(made.data.code);
    assert.equal(
      (await call('PUT', `/transmision${slug.replace('/torneos', '')}/mesas/1`, {}, visor)).status,
      200,
    );
  });

  it('al terminar la suscripción, sus torneos quedan en solo lectura y su página pública sigue', async () => {
    const ended = await call('DELETE', `/admin/cuentas/${visorId}/suscripcion`, undefined, boss);
    assert.equal(ended.status, 200);
    assert.equal(ended.data.role, 'visor');
    assert.equal(
      (await call('DELETE', `/admin/cuentas/${visorId}/suscripcion`, undefined, boss)).status,
      409,
    );

    // It sees its tournament, but can't change it.
    assert.equal((await call('GET', slug, undefined, visor)).status, 200);
    const changed = await call(
      'POST',
      `${slug}/participantes`,
      { name: 'Luis Campos', delegation: 'Club Norte', ranking: 900, gender: 'M', category: 'U15' },
      visor,
    );
    assert.equal(changed.status, 403);
    assert.equal(changed.data.code, 'solo-lectura');
    assert.equal((await call('DELETE', `${slug}/publico`, undefined, visor)).status, 403);

    // The broadcast too: seen, not changed.
    const broadcast = `/transmision${slug.replace('/torneos', '')}`;
    const seen = await call('GET', broadcast, undefined, visor);
    assert.equal(seen.status, 200);
    assert.equal(seen.data.readOnly, true);
    assert.equal((await call('PUT', `${broadcast}/mesas/2`, {}, visor)).status, 403);

    // Its public page stays.
    assert.equal((await call('GET', `/publico/${publicCode}`)).status, 200);
  });

  it('el superusuario ve y cambia cualquier torneo, también uno en solo lectura', async () => {
    const list = await call('GET', '/admin/torneos?buscar=nueva', undefined, boss);
    const items = list.data.items as {
      slug: string;
      editable: boolean;
      owner: { email: string };
      publicCode: string | null;
    }[];
    assert.deepEqual(
      items.map((item) => [item.slug, item.owner.email, item.editable, item.publicCode]),
      [['torneo-de-nueva', NEW.email, false, publicCode]],
    );
    assert.equal((await call('GET', slug, undefined, boss)).status, 200);
    const added = await call(
      'POST',
      `${slug}/participantes`,
      { name: 'Luis Campos', delegation: 'Club Norte', ranking: 900, gender: 'M', category: 'U15' },
      boss,
    );
    assert.equal(added.status, 201);
    // Another organizer still doesn't see it.
    assert.equal((await call('GET', slug, undefined, await login(FIXED))).status, 404);
  });

  it('un torneo en solo lectura se puede borrar', async () => {
    assert.equal((await call('DELETE', slug, undefined, visor)).status, 204);
    assert.equal((await call('GET', '/publico/' + publicCode)).status, 404);
  });
});

describe('Confirmar un correo a mano', () => {
  it('el superusuario confirma el correo de una cuenta cuyo enlace no llegó', async () => {
    const LATE = { name: 'Tardía', email: 'tardia@roles.test', password: 'clave-tardia-1' };
    assert.equal(
      (await call('POST', '/cuenta/registro', { ...LATE, acceptTerms: true })).status,
      201,
    );
    const mail = outbox.findLast((entry) => entry.to === LATE.email);
    const link = mail && /\/verificar\?token=([0-9a-f]+)/.exec(mail.text)?.[1];
    assert.ok(link);
    // It already logs in without confirming.
    assert.equal((await call('POST', '/sesion', LATE)).status, 200);

    const boss = await login(BOSS);
    const found = await call('GET', '/admin/cuentas?buscar=tardia', undefined, boss);
    const [account] = found.data.items as { id: string; verified: boolean }[];
    assert.equal(account.verified, false);
    const id = account.id;

    // Only the superuser.
    assert.equal(
      (await call('POST', `/admin/cuentas/${id}/confirmar`, undefined, await login(FIXED))).status,
      404,
    );
    const confirmed = await call('POST', `/admin/cuentas/${id}/confirmar`, undefined, boss);
    assert.equal(confirmed.status, 200);
    assert.deepEqual([confirmed.data.verified, confirmed.data.role], [true, 'visor']);
    assert.equal(
      (await call('POST', `/admin/cuentas/${id}/confirmar`, undefined, boss)).status,
      409,
    );
    // It still logs in; the link sent before no longer works.
    assert.equal((await call('POST', '/sesion', LATE)).status, 200);
    assert.equal((await call('POST', '/cuenta/verificar', { token: link })).status, 400);
  });
});

describe('Migración de roles', () => {
  it('las cuentas que ya tenían torneos quedan como organizadoras', async () => {
    const database = pgliteDatabase(new PGlite());
    try {
      const client = migrationClient(database);
      await migrate(
        client,
        MIGRATIONS.filter((migration) => migration.version < 35),
      );
      await database.exec(`
        INSERT INTO usuarios (id, nombre, email, password_hash, verificado) VALUES
          ('00000000-0000-4000-8000-000000000001', 'Con torneo', 'con@roles.test', 'x:y', true),
          ('00000000-0000-4000-8000-000000000002', 'Sin torneo', 'sin@roles.test', 'x:y', true);
        INSERT INTO torneos (slug, organizador_id, nombre, deporte_id, formato_id, mesas,
          tamano_grupo, clasificados_por_grupo, sembrado, puntuacion, sets_grupo, sets_llaves,
          puntos_set, margen_set, puntos_victoria, puntos_derrota, puntos_wo, tercer_puesto,
          minutos_partido, minutos_grupo, ramas)
        SELECT 'viejo', '00000000-0000-4000-8000-000000000001', 'Viejo', d.id, f.id, 2, 3, 2,
          true, 'sets', 5, 5, 11, 2, 2, 1, 0, false, 30, 60, '{Masculino}'
        FROM deportes d, formatos f
        WHERE d.codigo = 'tenis-de-mesa' AND f.codigo = 'grupos-eliminacion';
      `);
      await migrate(client);
      const rows = await database.transaction((sql) =>
        sql.query<{ email: string; plan: string | null; superusuario: boolean }>(
          `SELECT u.email, s.plan::text AS plan, u.superusuario
           FROM usuarios u LEFT JOIN suscripciones s ON s.usuario_id = u.id ORDER BY u.email`,
        ),
      );
      assert.deepEqual(
        rows.map((row) => [row.email, row.plan, row.superusuario]),
        [
          ['con@roles.test', 'sin_vencimiento', false],
          ['sin@roles.test', null, false],
        ],
      );
    } finally {
      await database.close();
    }
  });
});

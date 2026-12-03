// Account tests: signing up, confirming the email and choosing a new password, with real HTTP
// requests. No email provider is set: the emails stay in the outbox, and their links are read
// from there. Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Database } from '../src/db/database.ts';
import type { Mail } from '../src/services/mail.service.ts';
import { startTestApp } from './testApp.ts';

let api = '';
/** The database of the app, to start a second server on it. */
let database: Database;
let close: () => Promise<void> = () => Promise.resolve();
let outbox: Mail[] = [];

async function call(method: string, path: string, body?: unknown, token?: string) {
  const response = await fetch(`${api}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await response.text();
  return {
    status: response.status,
    data: (text === '' ? {} : JSON.parse(text)) as Record<string, unknown>,
  };
}

/** The token of the last link sent to `email` (to `path`: /verificar or /restablecer). */
function linkToken(email: string, path: string): string {
  const mail = outbox.findLast((entry) => entry.to === email);
  const found = mail && new RegExp(`${path}\\?token=([0-9a-f]+)`).exec(mail.text);
  assert.ok(found?.[1], `no llegó el enlace ${path} a ${email}`);
  return found[1];
}

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([
    { name: 'Fija', email: 'fija@club.test', password: 'clave-fija' },
  ]);
  process.env.APP_URL = 'http://app.test';
  ({ outbox } = await import('../src/services/mail.service.ts'));
  const app = await startTestApp();
  api = app.api;
  database = app.db;
  close = async () => {
    await app.stop();
    await app.db.close();
  };
});
after(async () => {
  await close();
});

const ANA = { name: '  Ana   Pérez ', email: 'Ana@Club.test', password: 'clave-de-ana' };

describe('Cuentas', () => {
  it('crea la cuenta, confirma el correo con el enlace y entra', async () => {
    const created = await call('POST', '/cuenta/registro', ANA);
    assert.equal(created.status, 201);
    assert.equal(outbox.at(-1)?.to, 'ana@club.test');
    assert.match(outbox.at(-1)?.text ?? '', /http:\/\/app\.test\/verificar\?token=/);

    // Not confirmed yet: the right password is answered with what to do.
    const early = await call('POST', '/sesion', { email: ANA.email, password: ANA.password });
    assert.equal(early.status, 403);
    assert.equal(early.data.code, 'correo-sin-confirmar');
    // A wrong password doesn't tell that the account exists.
    const wrong = await call('POST', '/sesion', { email: ANA.email, password: 'otra-clave' });
    assert.equal(wrong.status, 401);

    // A new link replaces the first one.
    const first = linkToken('ana@club.test', '/verificar');
    await call('POST', '/cuenta/reenviar-confirmacion', { email: ANA.email });
    const second = linkToken('ana@club.test', '/verificar');
    assert.notEqual(first, second);
    assert.equal((await call('POST', '/cuenta/verificar', { token: first })).status, 400);

    const verified = await call('POST', '/cuenta/verificar', { token: second });
    assert.equal(verified.status, 200);
    const user = verified.data.user as { name: string; email: string };
    assert.deepEqual([user.name, user.email], ['Ana Pérez', 'ana@club.test']);
    const me = await call('GET', '/sesion', undefined, String(verified.data.token));
    assert.equal(me.status, 200);
    // A link works once.
    assert.equal((await call('POST', '/cuenta/verificar', { token: second })).status, 400);

    // Confirmed: it logs in, and the email can't sign up again.
    const login = await call('POST', '/sesion', { email: ANA.email, password: ANA.password });
    assert.equal(login.status, 200);
    assert.equal((await call('POST', '/cuenta/registro', ANA)).status, 409);
  });

  it('revisa nombre, correo y contraseña', async () => {
    const bad = [
      { ...ANA, email: 'x@nada.test', name: 'A' },
      { ...ANA, email: 'sin-arroba' },
      { ...ANA, email: 'corta@club.test', password: '1234567' },
    ];
    for (const account of bad) {
      assert.equal((await call('POST', '/cuenta/registro', account)).status, 400);
    }
  });

  it('cambia la contraseña con el enlace y cierra las sesiones abiertas', async () => {
    const open = await call('POST', '/sesion', { email: ANA.email, password: ANA.password });
    const session = String(open.data.token);

    // The same answer for an email without account, and no email sent.
    const sentBefore = outbox.length;
    const unknown = await call('POST', '/cuenta/recuperar', { email: 'nadie@club.test' });
    const known = await call('POST', '/cuenta/recuperar', { email: ANA.email });
    assert.deepEqual(unknown, known);
    assert.equal(outbox.length, sentBefore + 1);
    const token = linkToken('ana@club.test', '/restablecer');

    const short = await call('POST', '/cuenta/restablecer', { token, password: 'corta' });
    assert.equal(short.status, 400);
    const changed = await call('POST', '/cuenta/restablecer', {
      token,
      password: 'nueva-clave-ana',
    });
    assert.equal(changed.status, 200);
    assert.equal((await call('GET', '/sesion', undefined, session)).status, 401);
    assert.equal(
      (await call('POST', '/cuenta/restablecer', { token, password: 'otra-clave-ana' })).status,
      400,
    );
    const old = await call('POST', '/sesion', { email: ANA.email, password: ANA.password });
    assert.equal(old.status, 401);
    const fresh = await call('POST', '/sesion', { email: ANA.email, password: 'nueva-clave-ana' });
    assert.equal(fresh.status, 200);
  });

  it('mi perfil: resumen, nombre, contraseña y sesiones', async () => {
    const login = () =>
      call('POST', '/sesion', { email: 'fija@club.test', password: 'clave-fija' });
    const here = String((await login()).data.token);
    const elsewhere = String((await login()).data.token);
    assert.equal((await call('GET', '/cuenta')).status, 401);

    const shown = await call('GET', '/cuenta', undefined, here);
    assert.equal(shown.status, 200);
    assert.equal((shown.data.user as { email: string }).email, 'fija@club.test');
    const summary = shown.data.summary as {
      tournaments: number;
      players: number;
      sessions: number;
    };
    // The fixed account owns the example tournament.
    assert.equal(summary.tournaments, 1);
    assert.ok(summary.players > 0);
    assert.ok(summary.sessions >= 2);

    // The name.
    assert.equal((await call('PATCH', '/cuenta', { name: 'X' }, here)).status, 400);
    const renamed = await call('PATCH', '/cuenta', { name: '  Fija   Nueva ' }, here);
    assert.equal(renamed.data.name, 'Fija Nueva');
    const me = await call('GET', '/sesion', undefined, here);
    assert.equal(me.data.name, 'Fija Nueva');

    // The password: the current one must be right, the new one valid and different.
    const change = (current: string, password: string) =>
      call('PUT', '/cuenta/contrasena', { current, password }, here);
    assert.equal((await change('mal-escrita', 'clave-fija-2')).status, 400);
    assert.equal((await change('clave-fija', 'corta')).status, 400);
    assert.equal((await change('clave-fija', 'clave-fija')).status, 400);
    const changed = await change('clave-fija', 'clave-fija-2');
    assert.equal(changed.status, 200);
    assert.ok(Number(changed.data.closed) >= 1);
    // This session goes on; the other device is out.
    assert.equal((await call('GET', '/sesion', undefined, here)).status, 200);
    assert.equal((await call('GET', '/sesion', undefined, elsewhere)).status, 401);
    const fresh = await call('POST', '/sesion', {
      email: 'fija@club.test',
      password: 'clave-fija-2',
    });
    assert.equal(fresh.status, 200);

    // Log out the other devices.
    const closed = await call('DELETE', '/cuenta/sesiones', undefined, here);
    assert.ok(Number(closed.data.closed) >= 1);
    assert.equal((await call('GET', '/sesion', undefined, String(fresh.data.token))).status, 401);
    assert.equal((await call('GET', '/sesion', undefined, here)).status, 200);

    // Back to the fixed password, for the next tests.
    await change('clave-fija-2', 'clave-fija');
  });

  it('una cuenta fija entra sin confirmar el correo', async () => {
    const login = await call('POST', '/sesion', {
      email: 'fija@club.test',
      password: 'clave-fija',
    });
    assert.equal(login.status, 200);
  });

  it('limita los intentos de inicio de sesión', async () => {
    const tries = [];
    for (let attempt = 0; attempt < 11; attempt++) {
      tries.push(
        (await call('POST', '/sesion', { email: 'fija@club.test', password: 'mal-escrita' }))
          .status,
      );
    }
    assert.equal(tries.at(-1), 429);
    // Another email isn't blocked by them.
    const other = await call('POST', '/sesion', { email: ANA.email, password: 'nueva-clave-ana' });
    assert.equal(other.status, 200);
  });

  it('dos servidores con la misma base de datos comparten el límite', async () => {
    const second = await startTestApp(database);
    const logIn = async (on: string) =>
      (
        await fetch(`${on}/sesion`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email: 'nadie@club.test', password: 'cualquiera' }),
        })
      ).status;
    try {
      const tries = [];
      for (let attempt = 0; attempt < 5; attempt++) tries.push(await logIn(api));
      for (let attempt = 0; attempt < 5; attempt++) tries.push(await logIn(second.api));
      assert.ok(tries.every((status) => status === 401));
      // The 11th, on either server, is one too many.
      assert.equal(await logIn(second.api), 429);
      assert.equal(await logIn(api), 429);
    } finally {
      await second.stop();
    }
  });
});

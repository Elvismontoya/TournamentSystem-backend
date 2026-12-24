// Account tests: signing up, confirming the email and choosing a new password, with real HTTP
// requests. No email provider is set: the emails stay in the outbox, and their links are read
// from there. Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { Database } from '../src/db/database.ts';
import { TERMS_VERSION } from '../src/models/legal.ts';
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

const ANA = {
  name: '  Ana   Pérez ',
  email: 'Ana@Club.test',
  password: 'clave-de-ana',
  acceptTerms: true,
};

describe('Cuentas', () => {
  it('crea la cuenta y entra de una vez; confirmar el correo es opcional', async () => {
    const created = await call('POST', '/cuenta/registro', ANA);
    assert.equal(created.status, 201);
    // Logged in at once: the answer is a session.
    const fresh = created.data.user as { name: string; email: string; role: string };
    assert.deepEqual(
      [fresh.name, fresh.email, fresh.role],
      ['Ana Pérez', 'ana@club.test', 'visor'],
    );
    assert.equal((await call('GET', '/sesion', undefined, String(created.data.token))).status, 200);
    // The link to confirm the email is sent anyway.
    assert.equal(outbox.at(-1)?.to, 'ana@club.test');
    assert.match(outbox.at(-1)?.text ?? '', /http:\/\/app\.test\/verificar\?token=/);

    // Not confirmed yet, and it logs in with its password all the same.
    const early = await call('POST', '/sesion', { email: ANA.email, password: ANA.password });
    assert.equal(early.status, 200);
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

    // Confirmed: it still logs in, and the email can't sign up again.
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

  it('sin aceptar los términos no se crea la cuenta; aceptados, se guarda cuándo y cuáles', async () => {
    // Its own app: the sign-ups above already used this client's allowance (5 an hour).
    const own = await startTestApp();
    const signUp = async (data: unknown) => {
      const response = await fetch(`${own.api}/cuenta/registro`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data),
      });
      return { status: response.status, data: (await response.json()) as { error?: string } };
    };
    try {
      const sent = outbox.length;
      const email = 'terminos@club.test';
      const base = { name: 'Teo', email, password: 'clave-de-teo' };
      // Missing, false, or anything that isn't true sent on purpose.
      for (const acceptTerms of [undefined, false, 'true', 1]) {
        const refused = await signUp({ ...base, acceptTerms });
        assert.equal(refused.status, 400);
        assert.match(refused.data.error ?? '', /Términos y condiciones/);
      }
      assert.equal(outbox.length, sent);

      assert.equal((await signUp({ ...base, acceptTerms: true })).status, 201);
      const [row] = await own.db.transaction((sql) =>
        sql.query<{ version: string; aceptados: boolean }>(
          `SELECT terminos_version AS version,
                  terminos_aceptados > now() - interval '1 minute' AS aceptados
           FROM usuarios WHERE email = $1`,
          [email],
        ),
      );
      assert.deepEqual(row, { version: TERMS_VERSION, aceptados: true });
    } finally {
      await own.stop();
      await own.db.close();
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

describe('Seguridad de las cuentas', () => {
  // A database of their own: the attempt limits above don't get in the way.
  let fresh: Awaited<ReturnType<typeof startTestApp>>;
  let on = '';
  const post = async (path: string, body: unknown, at = on, token?: string) => {
    const response = await fetch(`${at}${path}`, {
      method: path === '/cuenta/contrasena' ? 'PUT' : 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });
    return { status: response.status, data: (await response.json()) as Record<string, unknown> };
  };
  /** Starts the app again on the same database, as a restart does (fixed accounts again). */
  const restart = async (body: (at: string) => Promise<void>) => {
    const again = await startTestApp(fresh.db);
    try {
      await body(again.api);
    } finally {
      await again.stop();
    }
  };

  before(async () => {
    fresh = await startTestApp();
    on = fresh.api;
  });
  after(async () => {
    await fresh.stop();
    await fresh.db.close();
  });

  it('un correo ya registrado (aunque sin confirmar) no se puede registrar otra vez', async () => {
    const BEA = {
      name: 'Bea',
      email: 'bea@club.test',
      password: 'clave-de-bea',
      acceptTerms: true,
    };
    const first = await post('/cuenta/registro', BEA);
    assert.equal(first.status, 201);
    // The emails carry nothing typed in the form.
    assert.doesNotMatch(outbox.at(-1)?.text ?? '', /Bea/);
    const intruder = { ...BEA, name: 'Intrusa', password: 'clave-intrusa' };
    assert.equal((await post('/cuenta/registro', intruder)).status, 409);
    const taken = await post('/sesion', { email: BEA.email, password: intruder.password });
    assert.equal(taken.status, 401);
    assert.equal((await post('/sesion', BEA)).status, 200);
  });

  it('quien registró un correo ajeno lo pierde cuando su dueño recupera la contraseña', async () => {
    const email = 'dueno@club.test';
    const squatter = { name: 'Intruso', email, password: 'clave-intruso', acceptTerms: true };
    const squatted = await post('/cuenta/registro', squatter);
    assert.equal(squatted.status, 201);
    const squatterSession = String(squatted.data.token);

    // The owner asks for a new password: the link reaches their email.
    await post('/cuenta/recuperar', { email });
    const token = linkToken(email, '/restablecer');
    assert.equal(
      (await post('/cuenta/restablecer', { token, password: 'clave-del-dueno' })).status,
      200,
    );
    // The intruder is out, and their password no longer works.
    const me = await fetch(`${on}/sesion`, {
      headers: { Authorization: `Bearer ${squatterSession}` },
    });
    assert.equal(me.status, 401);
    assert.equal((await post('/sesion', squatter)).status, 401);
    assert.equal((await post('/sesion', { email, password: 'clave-del-dueno' })).status, 200);
  });

  it('al reiniciar, una cuenta fija conserva la contraseña que le puso su organizador', async () => {
    const login = await post('/sesion', { email: 'fija@club.test', password: 'clave-fija' });
    const token = String(login.data.token);
    const changed = await post(
      '/cuenta/contrasena',
      { current: 'clave-fija', password: 'clave-cambiada' },
      on,
      token,
    );
    assert.equal(changed.status, 200);

    await restart(async (at) => {
      const kept = await post(
        '/sesion',
        { email: 'fija@club.test', password: 'clave-cambiada' },
        at,
      );
      assert.equal(kept.status, 200);
      const old = await post('/sesion', { email: 'fija@club.test', password: 'clave-fija' }, at);
      assert.equal(old.status, 401);
    });
  });

  it('una cuenta fija registrada antes por otro sin confirmar queda con la contraseña fija', async () => {
    const email = 'nueva-fija@club.test';
    const early = { name: 'Otro', email, password: 'clave-de-otro', acceptTerms: true };
    assert.equal((await post('/cuenta/registro', early)).status, 201);

    const before = process.env.ACCOUNTS;
    process.env.ACCOUNTS = JSON.stringify([
      { name: 'Fija', email: 'fija@club.test', password: 'clave-fija' },
      { name: 'Nueva Fija', email, password: 'clave-nueva-fija' },
    ]);
    try {
      await restart(async (at) => {
        const fixed = await post('/sesion', { email, password: 'clave-nueva-fija' }, at);
        assert.equal(fixed.status, 200);
        assert.equal((fixed.data.user as { name: string }).name, 'Nueva Fija');
        assert.equal((await post('/sesion', early, at)).status, 401);
      });
    } finally {
      process.env.ACCOUNTS = before;
    }
  });

  it('limita a 30 los inicios de sesión por IP aunque cambie el correo', async () => {
    const own = await startTestApp();
    try {
      const tries: number[] = [];
      // Local requests may come from ::1 or 127.0.0.1, each with its own count: 61 at most.
      while (tries.length < 61 && tries.at(-1) !== 429) {
        const email = `nadie-${String(tries.length)}@club.test`;
        tries.push((await post('/sesion', { email, password: 'cualquiera' }, own.api)).status);
      }
      assert.ok(tries.slice(0, 30).every((status) => status === 401));
      assert.equal(tries.at(-1), 429);
    } finally {
      await own.stop();
      await own.db.close();
    }
  });
});

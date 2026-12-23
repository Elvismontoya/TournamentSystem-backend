// Accounts, in the usuarios table. They come from the sign-up form, or are the fixed ones
// (data/accounts.ts), created on start when missing (same email).

import { randomBytes, randomUUID, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { accountSeeds } from '../data/accounts.ts';
import { sql } from '../db/context.ts';
import type { User } from '../models/user.ts';
import {
  activeSubscriptionColumn,
  everSubscribed,
  grantSubscription,
} from './subscription.repository.ts';

// scrypt runs on libuv's thread pool (asynchronous): working out a hash doesn't stop the server
// from answering other requests meanwhile.
const derive = promisify(scrypt) as (
  password: string,
  salt: string,
  length: number,
) => Promise<Buffer>;

/** "salt:hash" of a password (scrypt). */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${(await derive(password, salt, 64)).toString('hex')}`;
}

/** Whether `password` is the one saved as "salt:hash" (in constant time). */
export async function passwordMatches(password: string, saved: string): Promise<boolean> {
  const [salt = '', hash = ''] = saved.split(':');
  const expected = Buffer.from(hash, 'hex');
  if (expected.length === 0) return false;
  const given = await derive(password, salt, expected.length);
  return timingSafeEqual(given, expected);
}

/**
 * A hash no password matches, worked out once: checking a password against it takes as long
 * as against a real one, so logging in with an unknown email doesn't answer any faster (which
 * would tell which emails have an account).
 */
let decoy: Promise<string> | undefined;
export function decoyHash(): Promise<string> {
  decoy ??= hashPassword(randomBytes(32).toString('hex'));
  return decoy;
}

const COLUMNS = `id, nombre AS name, email, password_hash AS "passwordHash", verificado AS verified,
  superusuario AS superuser, ${activeSubscriptionColumn('usuarios.id')} AS subscription`;

async function one(where: string, value: string): Promise<User | undefined> {
  const users = await sql().query<User>(`SELECT ${COLUMNS} FROM usuarios WHERE ${where}`, [value]);
  return users.at(0);
}

export const findUser = (id: string) => one('id = $1::uuid', id);

export const findUserByEmail = (email: string) => one('email = $1', email.trim().toLowerCase());

/** A new account (from the sign-up form): gets its id and is saved, as a «visor». */
export async function createUser(
  account: Omit<User, 'id' | 'superuser' | 'subscription'>,
): Promise<User> {
  const user: User = { id: randomUUID(), ...account, superuser: false, subscription: null };
  await sql().query(
    `INSERT INTO usuarios (id, nombre, email, password_hash, verificado)
     VALUES ($1, $2, $3, $4, $5)`,
    [user.id, user.name, user.email, user.passwordHash, user.verified],
  );
  return user;
}

/** Saves an account's changes (name, password, email confirmed): never its role. */
export async function saveUser(user: User): Promise<void> {
  await sql().query(
    `UPDATE usuarios SET nombre = $2, email = $3, password_hash = $4, verificado = $5
     WHERE id = $1`,
    [user.id, user.name, user.email, user.passwordHash, user.verified],
  );
}

/**
 * Records that the account accepted this version of the terms and the privacy policy, now (the
 * proof of its authorization).
 */
export async function recordTermsAccepted(userId: string, version: string): Promise<void> {
  await sql().query(
    'UPDATE usuarios SET terminos_version = $2, terminos_aceptados = now() WHERE id = $1',
    [userId, version],
  );
}

/**
 * Creates the fixed accounts (ACCOUNTS) that don't exist yet, by email. One that already exists
 * is left as it is: its organizer may have changed its name or password since (Mi perfil, or a
 * new password by email), and a restart must not bring the old one back. A fixed account's
 * email is the organizer's own: it doesn't need confirming. The fixed accounts are the
 * platform's own: one that never had a subscription gets one without end (one the superuser
 * ended stays ended). Returns the first one (the example tournament's owner).
 */
export async function seedAccounts(): Promise<User> {
  const seeded: User[] = [];
  for (const { name, email, password } of accountSeeds()) {
    const existing = await findUserByEmail(email);
    if (!existing) {
      seeded.push(
        await createUser({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          passwordHash: await hashPassword(password),
          verified: true,
        }),
      );
      continue;
    }
    // Signed up from the form but never confirmed: it isn't anyone's yet (whoever signed it up
    // may not own the email), so it takes the settings' name and password, confirmed.
    if (!existing.verified) {
      existing.name = name.trim();
      existing.passwordHash = await hashPassword(password);
      existing.verified = true;
      await saveUser(existing);
    }
    seeded.push(existing);
  }
  for (const account of seeded) {
    if (await everSubscribed(account.id)) continue;
    await grantSubscription(account.id, 'sin_vencimiento', 'inicial', null);
  }
  const first = seeded.at(0);
  if (!first) throw new Error('No hay cuentas de organizador.');
  return first;
}

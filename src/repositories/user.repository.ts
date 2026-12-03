// Accounts, in the usuarios table. They come from the sign-up form, or are the fixed ones
// (data/accounts.ts), created or updated on start (same email).

import { randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { accountSeeds } from '../data/accounts.ts';
import { sql } from '../db/context.ts';
import type { User } from '../models/user.ts';

/** "salt:hash" of a password (scrypt). */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

/** Whether `password` is the one saved as "salt:hash" (in constant time). */
export function passwordMatches(password: string, saved: string): boolean {
  const [salt = '', hash = ''] = saved.split(':');
  const expected = Buffer.from(hash, 'hex');
  const given = scryptSync(password, salt, expected.length);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

const COLUMNS =
  'id, nombre AS name, email, password_hash AS "passwordHash", verificado AS verified';

async function one(where: string, value: string): Promise<User | undefined> {
  const users = await sql().query<User>(`SELECT ${COLUMNS} FROM usuarios WHERE ${where}`, [value]);
  return users.at(0);
}

export const findUser = (id: string) => one('id = $1::uuid', id);

export const findUserByEmail = (email: string) => one('email = $1', email.trim().toLowerCase());

/** A new account (from the sign-up form): gets its id and is saved. */
export async function createUser(account: Omit<User, 'id'>): Promise<User> {
  const user: User = { id: randomUUID(), ...account };
  await sql().query(
    `INSERT INTO usuarios (id, nombre, email, password_hash, verificado)
     VALUES ($1, $2, $3, $4, $5)`,
    [user.id, user.name, user.email, user.passwordHash, user.verified],
  );
  return user;
}

/** Saves an account's changes (name, password, email confirmed). */
export async function saveUser(user: User): Promise<void> {
  await sql().query(
    `UPDATE usuarios SET nombre = $2, email = $3, password_hash = $4, verificado = $5
     WHERE id = $1`,
    [user.id, user.name, user.email, user.passwordHash, user.verified],
  );
}

/**
 * Creates the fixed accounts (ACCOUNTS) that don't exist yet, by email, and updates the ones
 * whose name or password changed there. A fixed account's email is the organizer's own: it
 * doesn't need confirming. Returns the first one (the example tournament's owner).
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
          passwordHash: hashPassword(password),
          verified: true,
        }),
      );
      continue;
    }
    if (
      existing.name !== name.trim() ||
      !existing.verified ||
      !passwordMatches(password, existing.passwordHash)
    ) {
      existing.name = name.trim();
      existing.passwordHash = hashPassword(password);
      existing.verified = true;
      await saveUser(existing);
    }
    seeded.push(existing);
  }
  const first = seeded.at(0);
  if (!first) throw new Error('No hay cuentas de organizador.');
  return first;
}

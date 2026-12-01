// Accounts storage: in memory, and written to the database when there is one (db/setup.ts).
// Accounts come from the sign-up form, or are the fixed ones (data/accounts.ts), created the
// first time they are needed; with a database, created or updated over the saved ones (same
// email).

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { accountSeeds } from '../data/accounts.ts';
import { persist } from '../db/persistence.ts';
import type { User } from '../models/user.ts';

let users: Map<string, User> | null = null;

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

/** A new account's id: random, so ids never repeat across restarts or servers. */
const newUserId = () => `u_${randomBytes(8).toString('hex')}`;

/**
 * Creates the fixed accounts missing in `saved` (by email) and updates the ones whose name or
 * password changed in ACCOUNTS; `makeId` gives the new ones their id. Returns the changed ones.
 */
function applySeeds(saved: Map<string, User>, makeId: (index: number) => string): User[] {
  const changed: User[] = [];
  accountSeeds().forEach(({ name, email, password }, index) => {
    const wanted = email.trim().toLowerCase();
    const existing = [...saved.values()].find((user) => user.email === wanted);
    if (!existing) {
      // A fixed account's email is the organizer's own: no need to confirm it.
      const user: User = {
        id: makeId(index),
        name: name.trim(),
        email: wanted,
        passwordHash: hashPassword(password),
        verified: true,
      };
      saved.set(user.id, user);
      changed.push(user);
    } else if (
      existing.name !== name.trim() ||
      !existing.verified ||
      !passwordMatches(password, existing.passwordHash)
    ) {
      existing.name = name.trim();
      existing.passwordHash = hashPassword(password);
      existing.verified = true;
      changed.push(existing);
    }
  });
  return changed;
}

/** Every account by id (in memory only: the fixed ones, created on first use). */
function all(): Map<string, User> {
  if (!users) {
    users = new Map();
    // Short ids in memory (u1, u2…), as there is nothing else to clash with.
    applySeeds(users, (index) => `u${String(index + 1)}`);
  }
  return users;
}

/** Replaces the accounts with the saved ones and adds or updates the fixed accounts. */
export function replaceUsers(saved: User[]): void {
  users = new Map(saved.map((user) => [user.id, user]));
  for (const user of applySeeds(users, newUserId)) {
    persist((store) => store.saveUser(user));
  }
}

/** A new account (from the sign-up form): gets its id and is saved. */
export function createUser(account: Omit<User, 'id'>): User {
  const user: User = { id: newUserId(), ...account };
  all().set(user.id, user);
  persist((store) => store.saveUser(user));
  return user;
}

/** Saves an account's changes (name, password, email confirmed). */
export function saveUser(user: User): void {
  all().set(user.id, user);
  persist((store) => store.saveUser(user));
}

export function findUser(id: string): User | undefined {
  return all().get(id);
}

export function findUserByEmail(email: string): User | undefined {
  const wanted = email.trim().toLowerCase();
  return [...all().values()].find((user) => user.email === wanted);
}

/** The first account: owner of the example tournament. */
export function firstUser(): User {
  const first = [...all().values()].at(0);
  if (!first) throw new Error('No hay cuentas de organizador.');
  return first;
}

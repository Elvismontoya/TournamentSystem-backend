// Accounts storage. In memory, created from the fixed accounts (data/accounts.ts) the first
// time they are needed. Replace with Sequelize queries keeping the same signatures.

import { randomBytes, scryptSync } from 'node:crypto';
import { accountSeeds } from '../data/accounts.ts';
import type { User } from '../models/user.ts';

let users: Map<string, User> | null = null;

/** "salt:hash" of a password (scrypt). */
export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  return `${salt}:${scryptSync(password, salt, 64).toString('hex')}`;
}

/** Every account by id (created on first use). */
function all(): Map<string, User> {
  if (!users) {
    users = new Map(
      accountSeeds().map(({ name, email, password }, index) => {
        const user: User = {
          id: `u${String(index + 1)}`,
          name: name.trim(),
          email: email.trim().toLowerCase(),
          passwordHash: hashPassword(password),
        };
        return [user.id, user];
      }),
    );
  }
  return users;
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

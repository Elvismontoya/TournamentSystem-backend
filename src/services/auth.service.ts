// Logging in and out. A session is a random token the frontend sends back in the
// Authorization header ("Bearer …"); it lives in memory (a restart logs everyone out) and
// expires after a while: 12 hours, or 30 days with "Recordarme".

import { randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { HttpError } from '../httpError.ts';
import { publicUser, type PublicUser, type User } from '../models/user.ts';
import { findUser, findUserByEmail } from '../repositories/user.repository.ts';

const HOUR = 60 * 60 * 1000;
const SHORT_SESSION = 12 * HOUR;
const LONG_SESSION = 30 * 24 * HOUR;

interface Session {
  userId: string;
  expires: number;
}

const sessions = new Map<string, Session>();

/** Whether `password` is the one saved as "salt:hash" (in constant time). */
function passwordMatches(password: string, saved: string): boolean {
  const [salt = '', hash = ''] = saved.split(':');
  const expected = Buffer.from(hash, 'hex');
  const given = scryptSync(password, salt, expected.length);
  return given.length === expected.length && timingSafeEqual(given, expected);
}

export interface LoginResult {
  token: string;
  user: PublicUser;
}

export function login(email: string, password: string, remember: boolean): LoginResult {
  const user = findUserByEmail(email);
  // The same answer for an unknown email and a wrong password: it doesn't tell which.
  if (!user || !passwordMatches(password, user.passwordHash)) {
    throw new HttpError(401, 'Correo o contraseña incorrectos.');
  }
  const token = randomBytes(32).toString('hex');
  sessions.set(token, {
    userId: user.id,
    expires: Date.now() + (remember ? LONG_SESSION : SHORT_SESSION),
  });
  return { token, user: publicUser(user) };
}

export function logout(token: string): void {
  sessions.delete(token);
}

/** The account of a session, or undefined if the token is unknown or expired. */
export function sessionUser(token: string): User | undefined {
  const session = sessions.get(token);
  if (!session) return undefined;
  if (session.expires < Date.now()) {
    sessions.delete(token);
    return undefined;
  }
  return findUser(session.userId);
}

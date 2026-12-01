// Logging in and out. A session is a random token the frontend sends back in the
// Authorization header ("Bearer …"); only its hash is kept (session.repository.ts, saved in
// the database when there is one) and it expires after a while: 12 hours, or 30 days with
// "Recordarme".

import { randomBytes } from 'node:crypto';
import { HttpError } from '../httpError.ts';
import { publicUser, type PublicUser, type User } from '../models/user.ts';
import {
  deleteSession,
  findSession,
  saveSession,
  tokenHash,
} from '../repositories/session.repository.ts';
import { findUser, findUserByEmail, passwordMatches } from '../repositories/user.repository.ts';

const HOUR = 60 * 60 * 1000;
const SHORT_SESSION = 12 * HOUR;
const LONG_SESSION = 30 * 24 * HOUR;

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
  saveSession({
    tokenHash: tokenHash(token),
    userId: user.id,
    expires: Date.now() + (remember ? LONG_SESSION : SHORT_SESSION),
  });
  return { token, user: publicUser(user) };
}

export function logout(token: string): void {
  deleteSession(tokenHash(token));
}

/** The account of a session, or undefined if the token is unknown or expired. */
export function sessionUser(token: string): User | undefined {
  const hash = tokenHash(token);
  const session = findSession(hash);
  if (!session) return undefined;
  if (session.expires < Date.now()) {
    deleteSession(hash);
    return undefined;
  }
  return findUser(session.userId);
}

// Logging in and out. A session is a random token the frontend sends back in the
// Authorization header ("Bearer …"); only its hash is kept (sesiones) and it expires after a
// while: 12 hours, or 30 days with "Recordarme".

import { randomBytes } from 'node:crypto';
import { HttpError } from '../httpError.ts';
import { publicUser, type PublicUser, type User } from '../models/user.ts';
import {
  deleteSession,
  findSession,
  saveSession,
  tokenHash,
} from '../repositories/session.repository.ts';
import {
  decoyHash,
  findUser,
  findUserByEmail,
  passwordMatches,
} from '../repositories/user.repository.ts';

const HOUR = 60 * 60 * 1000;
const SHORT_SESSION = 12 * HOUR;
const LONG_SESSION = 30 * 24 * HOUR;

export interface LoginResult {
  token: string;
  user: PublicUser;
}

/** Error code of an account whose email isn't confirmed yet (the frontend offers a new link). */
export const UNCONFIRMED_EMAIL = 'correo-sin-confirmar';

export async function login(
  email: string,
  password: string,
  remember: boolean,
): Promise<LoginResult> {
  const user = await findUserByEmail(email);
  // The same answer for an unknown email and a wrong password, in the same time (an unknown
  // email is checked against a decoy hash): it doesn't tell which.
  const matches = await passwordMatches(password, user?.passwordHash ?? (await decoyHash()));
  if (!user || !matches) {
    throw new HttpError(401, 'Correo o contraseña incorrectos.');
  }
  // Only once the password is right: it doesn't reveal which emails have an account.
  if (!user.verified) {
    throw new HttpError(
      403,
      'Confirma tu correo para entrar: abre el enlace que te enviamos.',
      undefined,
      UNCONFIRMED_EMAIL,
    );
  }
  return startSession(user, remember);
}

/** A new session for the account (logged in). */
export async function startSession(user: User, remember: boolean): Promise<LoginResult> {
  const token = randomBytes(32).toString('hex');
  await saveSession({
    tokenHash: tokenHash(token),
    userId: user.id,
    expires: Date.now() + (remember ? LONG_SESSION : SHORT_SESSION),
  });
  return { token, user: publicUser(user) };
}

export async function logout(token: string): Promise<void> {
  await deleteSession(tokenHash(token));
}

/** The account of a session, or undefined if the token is unknown or expired. */
export async function sessionUser(token: string): Promise<User | undefined> {
  const hash = tokenHash(token);
  const session = await findSession(hash);
  if (!session) return undefined;
  if (session.expires < Date.now()) {
    await deleteSession(hash);
    return undefined;
  }
  return findUser(session.userId);
}

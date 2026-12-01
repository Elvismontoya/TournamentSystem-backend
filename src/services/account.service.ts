// Accounts made by the organizers themselves: sign up, confirm the email with a link (then the
// account can log in), and choose a new password with a link when it is forgotten. The links
// are one-time and expire; answers about an email never reveal whether it has an account,
// except signing up with one already confirmed.

import { randomBytes } from 'node:crypto';
import type { AccountToken } from '../db/store.ts';
import { HttpError } from '../httpError.ts';
import type { User } from '../models/user.ts';
import {
  deleteAccountToken,
  deleteAccountTokensOf,
  findAccountToken,
  saveAccountToken,
} from '../repositories/accountToken.repository.ts';
import { deleteSessionsOf, tokenHash } from '../repositories/session.repository.ts';
import {
  createUser,
  findUser,
  findUserByEmail,
  hashPassword,
  saveUser,
} from '../repositories/user.repository.ts';
import { startSession, type LoginResult } from './auth.service.ts';
import { appUrl, linkMail, sendMail } from './mail.service.ts';

const HOUR = 60 * 60 * 1000;
/** How long the links last. */
const LINK_HOURS: Record<AccountToken['kind'], number> = { verify: 48, reset: 1 };

const MIN_PASSWORD = 8;
const MAX_PASSWORD = 200;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function checkedName(name: string): string {
  const trimmed = name.trim().replace(/\s+/g, ' ');
  if (trimmed.length < 2 || trimmed.length > 80) {
    throw new HttpError(400, 'Escribe tu nombre (de 2 a 80 caracteres).');
  }
  return trimmed;
}

function checkedEmail(email: string): string {
  const trimmed = email.trim().toLowerCase();
  if (trimmed.length > 254 || !EMAIL.test(trimmed)) {
    throw new HttpError(400, 'Escribe un correo válido (nombre@dominio.com).');
  }
  return trimmed;
}

export function checkedPassword(password: string): string {
  if (password.length < MIN_PASSWORD || password.length > MAX_PASSWORD) {
    throw new HttpError(
      400,
      `La contraseña debe tener de ${String(MIN_PASSWORD)} a ${String(MAX_PASSWORD)} caracteres.`,
    );
  }
  return password;
}

/** A new one-time link for the account (replacing the earlier ones of that kind): its token. */
function newLink(user: User, kind: AccountToken['kind']): string {
  deleteAccountTokensOf(user.id, kind);
  const token = randomBytes(32).toString('hex');
  saveAccountToken({
    tokenHash: tokenHash(token),
    userId: user.id,
    kind,
    expires: Date.now() + LINK_HOURS[kind] * HOUR,
  });
  return token;
}

/** The account of a valid link of that kind (it is used up later, when the step is done). */
function linkAccount(token: string, kind: AccountToken['kind']): { user: User; hash: string } {
  const hash = tokenHash(token);
  const link = findAccountToken(hash);
  const user = link ? findUser(link.userId) : undefined;
  if (!link || link.kind !== kind || link.expires < Date.now() || !user) {
    if (link && link.expires < Date.now()) deleteAccountToken(hash);
    throw new HttpError(
      400,
      kind === 'verify'
        ? 'El enlace no es válido o ya venció: pide uno nuevo desde «Iniciar sesión».'
        : 'El enlace no es válido o ya venció: pide uno nuevo desde «¿Olvidaste tu contraseña?».',
    );
  }
  return { user, hash };
}

function verificationMail(user: User): Promise<void> {
  const token = newLink(user, 'verify');
  return sendMail(
    linkMail(
      user.email,
      'Confirma tu correo · Tournament System',
      [
        `Hola, ${user.name}:`,
        'Confirma tu correo para empezar a crear y organizar tus torneos.',
        `El enlace vence en ${String(LINK_HOURS.verify)} horas.`,
      ],
      'Confirmar mi correo',
      `${appUrl()}/verificar?token=${token}`,
    ),
  );
}

/** Sends a mail without making the answer wait (and without telling, by the delay, whether
 * the email has an account): a failure is only logged. */
function sendLater(sending: () => Promise<void>): void {
  void sending().catch((error: unknown) => {
    console.error('No se pudo enviar un correo:', error);
  });
}

/**
 * Creates an account and sends the link to confirm its email. An email whose account isn't
 * confirmed yet is signed up again (new name, password and link): only its owner can confirm.
 */
export async function register(name: string, email: string, password: string): Promise<void> {
  const account = {
    name: checkedName(name),
    email: checkedEmail(email),
    passwordHash: hashPassword(checkedPassword(password)),
  };
  const existing = findUserByEmail(account.email);
  if (existing?.verified) {
    throw new HttpError(
      409,
      'Ya hay una cuenta con ese correo: inicia sesión o recupera tu contraseña.',
    );
  }
  const user = existing
    ? (() => {
        Object.assign(existing, account);
        saveUser(existing);
        return existing;
      })()
    : createUser({ ...account, verified: false });
  try {
    await verificationMail(user);
  } catch (error) {
    console.error('No se pudo enviar el correo de confirmación:', error);
    throw new HttpError(
      502,
      'La cuenta quedó creada, pero no pudimos enviarte el correo: pide otro desde «Iniciar sesión».',
    );
  }
}

/** Sends a new confirmation link, if the email has an account still to confirm. */
export function resendVerification(email: string): void {
  const user = findUserByEmail(email);
  if (user && !user.verified) sendLater(() => verificationMail(user));
}

/** Confirms the email of the link's account and logs it in. */
export function verifyEmail(token: string): LoginResult {
  const { user, hash } = linkAccount(token, 'verify');
  deleteAccountToken(hash);
  if (!user.verified) {
    user.verified = true;
    saveUser(user);
  }
  return startSession(user, false);
}

/** Sends a link to choose a new password, if the email has an account. */
export function requestPasswordReset(email: string): void {
  const user = findUserByEmail(email);
  if (!user) return;
  sendLater(() => {
    const token = newLink(user, 'reset');
    return sendMail(
      linkMail(
        user.email,
        'Cambia tu contraseña · Tournament System',
        [
          `Hola, ${user.name}:`,
          'Pediste cambiar la contraseña de tu cuenta. Si no fuiste tú, ignora este correo.',
          `El enlace vence en ${String(LINK_HOURS.reset)} hora.`,
        ],
        'Elegir una contraseña nueva',
        `${appUrl()}/restablecer?token=${token}`,
      ),
    );
  });
}

/**
 * Sets the new password of the link's account, and logs it out everywhere (whoever had it
 * open can't go on). The email is confirmed too: the link reached it.
 */
export function resetPassword(token: string, password: string): void {
  const checked = checkedPassword(password);
  const { user } = linkAccount(token, 'reset');
  user.passwordHash = hashPassword(checked);
  user.verified = true;
  saveUser(user);
  deleteAccountTokensOf(user.id, 'reset');
  deleteSessionsOf(user.id);
}

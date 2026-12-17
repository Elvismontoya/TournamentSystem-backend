// Accounts made by the organizers themselves: sign up, confirm the email with a link (then the
// account can log in), and choose a new password with a link when it is forgotten. The links
// are one-time and expire; answers about an email never reveal whether it has an account,
// except signing up with one already confirmed. The emails carry no text typed by whoever asked
// for them (not even the account's name): anyone can sign up someone else's email, and the
// email must not carry their message.

import { randomBytes } from 'node:crypto';
import { afterCommit, keepChanges } from '../db/context.ts';
import { HttpError } from '../httpError.ts';
import { TERMS_VERSION } from '../models/legal.ts';
import type { User } from '../models/user.ts';
import {
  deleteAccountToken,
  deleteAccountTokensOf,
  findAccountToken,
  saveAccountToken,
  type AccountToken,
} from '../repositories/accountToken.repository.ts';
import { deleteSessionsOf, tokenHash } from '../repositories/session.repository.ts';
import {
  createUser,
  findUser,
  findUserByEmail,
  hashPassword,
  recordTermsAccepted,
  saveUser,
} from '../repositories/user.repository.ts';
import { startSession, type LoginResult } from './auth.service.ts';
import { appUrl, linkMail, sendMail, type Mail } from './mail.service.ts';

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
async function newLink(user: User, kind: AccountToken['kind']): Promise<string> {
  await deleteAccountTokensOf(user.id, kind);
  const token = randomBytes(32).toString('hex');
  await saveAccountToken({
    tokenHash: tokenHash(token),
    userId: user.id,
    kind,
    expires: Date.now() + LINK_HOURS[kind] * HOUR,
  });
  return token;
}

/** The account of a valid link of that kind (it is used up later, when the step is done). */
async function linkAccount(
  token: string,
  kind: AccountToken['kind'],
): Promise<{ user: User; hash: string }> {
  const hash = tokenHash(token);
  const link = await findAccountToken(hash);
  const user = link ? await findUser(link.userId) : undefined;
  if (!link || link.kind !== kind || link.expires < Date.now() || !user) {
    throw new HttpError(
      400,
      kind === 'verify'
        ? 'El enlace no es válido o ya venció: pide uno nuevo desde «Iniciar sesión».'
        : 'El enlace no es válido o ya venció: pide uno nuevo desde «¿Olvidaste tu contraseña?».',
    );
  }
  return { user, hash };
}

/** The email with a new link to confirm the account's email (the link is saved now). */
async function verificationMail(user: User): Promise<Mail> {
  const token = await newLink(user, 'verify');
  return linkMail(
    user.email,
    'Confirma tu correo · Tournament System',
    [
      'Hola:',
      'Confirma tu correo para empezar a crear y organizar tus torneos en Tournament System.',
      `El enlace vence en ${String(LINK_HOURS.verify)} horas.`,
    ],
    'Confirmar mi correo',
    `${appUrl()}/verificar?token=${token}`,
  );
}

/**
 * Sends a mail once its link is saved (after the commit), without making the answer wait
 * (nor telling, by the delay, whether the email has an account): a failure is only logged.
 */
function sendLater(mail: Mail): void {
  afterCommit(() => {
    void sendMail(mail).catch((error: unknown) => {
      console.error('No se pudo enviar un correo:', error);
    });
  });
}

/**
 * Creates an account and sends the link to confirm its email. An email already signed up but
 * not confirmed only gets a new link: its name and password stay as they were. Changing them
 * would let someone else sign up the same email with their own password before its owner
 * confirms it, and then log into the account the owner confirmed. Whoever forgot the password
 * they chose confirms first, then picks a new one (¿Olvidaste tu contraseña?).
 *
 * Only with the terms and the privacy policy accepted (the box is ticked by the person, never
 * beforehand): the version accepted and when are kept, as the proof of the authorization to
 * process their data (Ley 1581 de 2012).
 */
export async function register(
  name: string,
  email: string,
  password: string,
  acceptedTerms: boolean,
): Promise<void> {
  if (!acceptedTerms) {
    throw new HttpError(
      400,
      'Para crear la cuenta acepta los Términos y condiciones y la Política de privacidad.',
    );
  }
  const checkedEmailAddress = checkedEmail(email);
  const account = {
    name: checkedName(name),
    email: checkedEmailAddress,
    passwordHash: await hashPassword(checkedPassword(password)),
  };
  const existing = await findUserByEmail(checkedEmailAddress);
  if (existing?.verified) {
    throw new HttpError(
      409,
      'Ya hay una cuenta con ese correo: inicia sesión o recupera tu contraseña.',
    );
  }
  const user = existing ?? (await createUser({ ...account, verified: false }));
  await recordTermsAccepted(user.id, TERMS_VERSION);
  const mail = await verificationMail(user);
  try {
    await sendMail(mail);
  } catch (error) {
    console.error('No se pudo enviar el correo de confirmación:', error);
    // The account and its link stay, though the answer is an error: another link can be asked.
    keepChanges();
    throw new HttpError(
      502,
      'La cuenta quedó creada, pero no pudimos enviarte el correo: pide otro desde «Iniciar sesión».',
    );
  }
}

/** Sends a new confirmation link, if the email has an account still to confirm. */
export async function resendVerification(email: string): Promise<void> {
  const user = await findUserByEmail(email);
  if (user && !user.verified) sendLater(await verificationMail(user));
}

/** Confirms the email of the link's account and logs it in. */
export async function verifyEmail(token: string): Promise<LoginResult> {
  const { user, hash } = await linkAccount(token, 'verify');
  await deleteAccountToken(hash);
  if (!user.verified) {
    user.verified = true;
    await saveUser(user);
  }
  return startSession(user, false);
}

/** Sends a link to choose a new password, if the email has an account. */
export async function requestPasswordReset(email: string): Promise<void> {
  const user = await findUserByEmail(email);
  if (!user) return;
  const token = await newLink(user, 'reset');
  sendLater(
    linkMail(
      user.email,
      'Cambia tu contraseña · Tournament System',
      [
        'Hola:',
        'Pediste cambiar la contraseña de tu cuenta de Tournament System. Si no fuiste tú, ignora este correo.',
        `El enlace vence en ${String(LINK_HOURS.reset)} hora.`,
      ],
      'Elegir una contraseña nueva',
      `${appUrl()}/restablecer?token=${token}`,
    ),
  );
}

/**
 * Sets the new password of the link's account, and logs it out everywhere (whoever had it
 * open can't go on). The email is confirmed too: the link reached it.
 */
export async function resetPassword(token: string, password: string): Promise<void> {
  const checked = checkedPassword(password);
  const { user } = await linkAccount(token, 'reset');
  user.passwordHash = await hashPassword(checked);
  user.verified = true;
  await saveUser(user);
  await deleteAccountTokensOf(user.id, 'reset');
  await deleteSessionsOf(user.id);
}

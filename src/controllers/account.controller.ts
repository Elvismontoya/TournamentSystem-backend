// Controllers of the accounts: sign up (logged in at once), confirm the email (optional), and
// choose a new password.
import type { RequestHandler } from 'express';
import * as account from '../services/account.service.ts';
import { body, str } from './parse.ts';

/** The same answer whether the email has an account or not. */
const SENT_IF_EXISTS = 'Si el correo tiene una cuenta, te llegará un enlace en unos minutos.';

/** Creates the account and answers its session ({ token, user }): it is logged in at once. */
export const register: RequestHandler = async (request, response) => {
  const data = body(request);
  const session = await account.register(
    str(data.name, 'name'),
    str(data.email, 'email'),
    str(data.password, 'password'),
    // Only a true sent on purpose: the box ticked in the form.
    data.acceptTerms === true,
  );
  response.status(201).json(session);
};

export const verify: RequestHandler = async (request, response) => {
  response.json(await account.verifyEmail(str(body(request).token, 'token')));
};

export const resendVerification: RequestHandler = async (request, response) => {
  await account.resendVerification(str(body(request).email, 'email'));
  response.json({ message: SENT_IF_EXISTS });
};

export const requestPasswordReset: RequestHandler = async (request, response) => {
  await account.requestPasswordReset(str(body(request).email, 'email'));
  response.json({ message: SENT_IF_EXISTS });
};

export const resetPassword: RequestHandler = async (request, response) => {
  const data = body(request);
  await account.resetPassword(str(data.token, 'token'), str(data.password, 'password'));
  response.json({ message: 'Listo: tu contraseña cambió. Inicia sesión con la nueva.' });
};

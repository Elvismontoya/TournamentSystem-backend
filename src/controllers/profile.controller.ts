// Controllers of the logged-in organizer's own account (Mi perfil).
import type { RequestHandler } from 'express';
import { currentUser } from '../middleware/auth.ts';
import * as profile from '../services/profile.service.ts';
import { body, str } from './parse.ts';

/** The session's token (after requireAuth there is one). */
const sessionToken = (locals: { token?: string }) => locals.token ?? '';

export const show: RequestHandler = async (_request, response) => {
  response.json(await profile.profile(currentUser(response)));
};

/** { name } */
export const rename: RequestHandler = async (request, response) => {
  response.json(await profile.rename(currentUser(response), str(body(request).name, 'name')));
};

/** { current, password } */
export const changePassword: RequestHandler = async (request, response) => {
  const data = body(request);
  response.json(
    await profile.changePassword(
      currentUser(response),
      sessionToken(response.locals),
      str(data.current, 'current'),
      str(data.password, 'password'),
    ),
  );
};

export const logoutOthers: RequestHandler = async (_request, response) => {
  response.json(await profile.logoutOthers(currentUser(response), sessionToken(response.locals)));
};

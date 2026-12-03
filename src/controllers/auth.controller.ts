// Controllers of the session: log in, log out and who is logged in.
import type { RequestHandler } from 'express';
import { currentUser } from '../middleware/auth.ts';
import { publicUser } from '../models/user.ts';
import * as auth from '../services/auth.service.ts';
import { body, bool, str } from './parse.ts';

export const login: RequestHandler = async (request, response) => {
  const data = body(request);
  const remember = data.remember === undefined ? false : bool(data.remember, 'remember');
  response.json(
    await auth.login(str(data.email, 'email'), str(data.password, 'password'), remember),
  );
};

export const logout: RequestHandler = async (_request, response) => {
  const { token } = response.locals;
  if (token) await auth.logout(token);
  response.sendStatus(204);
};

export const me: RequestHandler = (_request, response) => {
  response.json(publicUser(currentUser(response)));
};

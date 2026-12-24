// Who is asking. `authenticate` reads the session (if any) for every request; `requireAuth`
// lets through only logged-in accounts, `requireOrganizer` only those that can create
// tournaments (an active subscription, or the superuser, and a confirmed email: logging in
// doesn't need it, creating does), `requireSuperuser` only the
// superuser, and `requireOwner` only the owner of the tournament in the URL (or the superuser).
// Someone else's tournament answers as if it didn't exist (404): the answer doesn't tell which
// tournaments there are. A tournament whose owner has no active subscription is read only.

import type { RequestHandler, Response } from 'express';
import { currentWork } from '../db/context.ts';
import { HttpError } from '../httpError.ts';
import { canOrganize, type User } from '../models/user.ts';
import { findTournament } from '../repositories/tournament.repository.ts';
import {
  checkEditable,
  NEEDS_CONFIRMED_EMAIL,
  NEEDS_SUBSCRIPTION,
  NO_SUBSCRIPTION,
  UNCONFIRMED_EMAIL,
} from '../services/access.service.ts';
import { sessionUser } from '../services/auth.service.ts';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      /** The logged-in account, if the request has a valid session. */
      user?: User;
      /** The session's token (to log out). */
      token?: string;
    }
  }
}

/** The token of "Authorization: Bearer <token>", if sent. */
function bearerToken(header: string | undefined): string | null {
  const match = /^Bearer\s+(\S+)$/i.exec(header ?? '');
  return match?.[1] ?? null;
}

export const authenticate: RequestHandler = async (request, response, next) => {
  const token = bearerToken(request.headers.authorization);
  const user = token ? await sessionUser(token) : undefined;
  if (token && user) {
    response.locals.user = user;
    response.locals.token = token;
    // Who made each change (the audit trail).
    currentWork().userId = user.id;
  }
  next();
};

/** The logged-in account (after requireAuth). */
export function currentUser(response: Response): User {
  const { user } = response.locals;
  if (!user) throw new HttpError(401, 'Inicia sesión para continuar.');
  return user;
}

export const requireAuth: RequestHandler = (_request, response, next) => {
  if (!response.locals.user) {
    throw new HttpError(401, 'Inicia sesión para continuar.');
  }
  next();
};

/** Only an account that can create tournaments, with its email confirmed (after requireAuth). */
export const requireOrganizer: RequestHandler = (_request, response, next) => {
  const user = currentUser(response);
  if (!canOrganize(user)) {
    throw new HttpError(403, NEEDS_SUBSCRIPTION, undefined, NO_SUBSCRIPTION);
  }
  if (!user.verified) {
    throw new HttpError(403, NEEDS_CONFIRMED_EMAIL, undefined, UNCONFIRMED_EMAIL);
  }
  next();
};

/** Only the superuser (after requireAuth). Anyone else gets a 404: no such page. */
export const requireSuperuser: RequestHandler = (_request, response, next) => {
  if (!currentUser(response).superuser) throw new HttpError(404, 'No encontrado.');
  next();
};

/** A change to a tournament (deleting it is always allowed: the owner's data is the owner's). */
const changes = (method: string, path: string) =>
  method !== 'GET' && method !== 'HEAD' && !(method === 'DELETE' && path === '/');

export const requireOwner: RequestHandler = async (request, response, next) => {
  const user = currentUser(response);
  const tournament = findTournament(String(request.params.tournamentId));
  if (!tournament || (tournament.ownerId !== user.id && !user.superuser)) {
    throw new HttpError(404, 'Torneo no encontrado.');
  }
  // The path inside the tournament: "/" is the tournament itself.
  const inside = request.path.replace(/^\/[^/]+/, '') || '/';
  if (changes(request.method, inside)) await checkEditable(tournament.ownerId, user);
  next();
};

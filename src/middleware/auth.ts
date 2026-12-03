// Who is asking. `authenticate` reads the session (if any) for every request; `requireAuth`
// lets through only logged-in organizers, and `requireOwner` only the owner of the tournament
// in the URL. Seeing or changing a tournament needs both.

import type { RequestHandler, Response } from 'express';
import { currentWork } from '../db/context.ts';
import { HttpError } from '../httpError.ts';
import type { User } from '../models/user.ts';
import { findTournament } from '../repositories/tournament.repository.ts';
import { sessionUser } from '../services/auth.service.ts';

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Locals {
      /** The logged-in organizer, if the request has a valid session. */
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

/** The logged-in organizer (after requireAuth). */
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

export const requireOwner: RequestHandler = (request, response, next) => {
  const user = currentUser(response);
  const tournament = findTournament(String(request.params.tournamentId));
  if (!tournament) throw new HttpError(404, 'Torneo no encontrado.');
  if (tournament.ownerId !== user.id) {
    throw new HttpError(403, 'Este torneo es de otro organizador: solo quien lo creó puede verlo.');
  }
  next();
};

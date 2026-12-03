// A limit on how many times something can be tried in a while (logging in, signing up, asking
// for a password link), so nobody can guess passwords or flood an inbox. Counted in PostgreSQL
// per action and key (the client's IP, and the email when it matters): several backends share
// the count, and a restart doesn't reset it.
//
// The attempt is counted in a transaction of its own, before the request's: a failed login
// (401) rolls the request back, but the attempt stays counted.

import type { Request, RequestHandler } from 'express';
import { inTransaction } from '../db/context.ts';
import type { Database } from '../db/database.ts';
import { HttpError } from '../httpError.ts';
import { countAttempt } from '../repositories/attempt.repository.ts';

export interface Limit {
  /** The action counted ("sesion", "registro"…): each one has its own count. */
  name: string;
  /** Attempts allowed in the window. */
  max: number;
  minutes: number;
  /** What is counted (default: the client's IP). */
  key?: (request: Request) => string;
}

export function rateLimit(db: Database, { name, max, minutes, key }: Limit): RequestHandler {
  return (request, response, next) => {
    const who = key ? key(request) : (request.ip ?? 'desconocido');
    inTransaction(db, () => countAttempt(`${name}|${who}`, minutes)).then(
      ({ count, retryAfter }) => {
        if (count <= max) {
          next();
          return;
        }
        response.setHeader('Retry-After', String(retryAfter));
        next(new HttpError(429, 'Demasiados intentos: espera unos minutos y vuelve a intentarlo.'));
      },
      (error: unknown) => {
        console.error('No se pudo contar el intento:', error);
        next(
          new HttpError(503, 'La base de datos no responde. Vuelve a intentarlo en un momento.'),
        );
      },
    );
  };
}

// A limit on how often the public pages can be read (the tournament by its link, the tables'
// scoreboards and their live streams), so nobody can flood the server with them. Counted in
// memory per client IP, in windows of a minute: these reads come often (each page refreshes
// itself), so counting them in PostgreSQL as the login attempts are (rateLimit.ts) would cost a
// write per read. The limit is generous: on a tournament day, the whole venue's WiFi comes from
// a single IP. With several backends, each one counts its own.

import type { Request, RequestHandler } from 'express';
import { HttpError } from '../httpError.ts';

export interface ReadLimit {
  /** Reads allowed per client in each window. */
  max: number;
  /** The window's length (default: a minute). */
  windowMs?: number;
  /** The time now (tests pass their own). */
  now?: () => number;
}

/** A client's count in the current window. */
interface Window {
  count: number;
  endsAt: number;
}

export const TOO_MANY_READS =
  'Demasiadas consultas desde esta conexión: espera un momento y vuelve a intentarlo.';

export function readLimit({ max, windowMs = 60_000, now = Date.now }: ReadLimit): RequestHandler {
  const windows = new Map<string, Window>();
  let sweptAt = now();
  return (request: Request, response, next) => {
    const at = now();
    // Now and then, the windows already over go (the map doesn't grow forever).
    if (at - sweptAt > windowMs) {
      for (const [client, window] of windows) if (window.endsAt <= at) windows.delete(client);
      sweptAt = at;
    }
    const client = request.ip ?? 'desconocido';
    let window = windows.get(client);
    if (!window || window.endsAt <= at) {
      window = { count: 0, endsAt: at + windowMs };
      windows.set(client, window);
    }
    window.count += 1;
    if (window.count <= max) {
      next();
      return;
    }
    response.setHeader('Retry-After', String(Math.ceil((window.endsAt - at) / 1000)));
    next(new HttpError(429, TOO_MANY_READS));
  };
}

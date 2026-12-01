// A limit on how many times something can be tried in a while (logging in, signing up, asking
// for a password link), so nobody can guess passwords or flood an inbox. Counted in memory per
// key (the client's IP, and the email when it matters).

import type { Request, RequestHandler } from 'express';
import { HttpError } from '../httpError.ts';

interface Window {
  count: number;
  resets: number;
}

export function rateLimit({
  max,
  minutes,
  key,
}: {
  /** Attempts allowed in the window. */
  max: number;
  minutes: number;
  /** What is counted (default: the client's IP). */
  key?: (request: Request) => string;
}): RequestHandler {
  const windows = new Map<string, Window>();
  const length = minutes * 60 * 1000;
  return (request, response, next) => {
    const now = Date.now();
    // Old windows go, so the map doesn't keep growing.
    if (windows.size > 10_000) {
      for (const [name, window] of windows) if (window.resets < now) windows.delete(name);
    }
    const name = key ? key(request) : (request.ip ?? 'desconocido');
    let window = windows.get(name);
    if (!window || window.resets < now) {
      window = { count: 0, resets: now + length };
      windows.set(name, window);
    }
    window.count++;
    if (window.count > max) {
      response.setHeader('Retry-After', String(Math.ceil((window.resets - now) / 1000)));
      throw new HttpError(429, 'Demasiados intentos: espera unos minutos y vuelve a intentarlo.');
    }
    next();
  };
}

// The attempt limits of the API, mounted at /api BEFORE the request's transaction (app.ts): each
// attempt is counted on its own, so it stays counted even when the request fails. A request
// within the limit goes on to its route (routes/index.ts).
import { Router, type Request, type RequestHandler } from 'express';
import type { Database } from '../db/database.ts';
import { rateLimit, type Limit } from '../middleware/rateLimit.ts';

/** The client's IP and the email in the body: someone mistyping doesn't block another account. */
function ipAndEmail(request: Request): string {
  const email = (request.body as { email?: unknown } | undefined)?.email;
  return `${request.ip ?? ''}|${typeof email === 'string' ? email.trim().toLowerCase() : ''}`;
}

/** `publicReads`: the limit of the public pages' reads (in memory, middleware/readLimit.ts). */
export function limitsRouter(db: Database, publicReads: RequestHandler): Router {
  const router = Router();
  // The public pages, read without a session: the tournaments' list and each one by its link,
  // and the tables' scoreboards (the overlay, the portal).
  router.use('/publico', publicReads);
  router.use('/vivo', publicReads);
  const limit = (options: Limit) => rateLimit(db, options);

  // Logging in: 10 tries every 15 minutes per IP and email, enough to mistype, not to guess;
  // and 30 per IP whatever the email, so nobody can try a few passwords on many accounts.
  router.post(
    '/sesion',
    limit({ name: 'sesion', max: 10, minutes: 15, key: ipAndEmail }),
    limit({ name: 'sesion-ip', max: 30, minutes: 15 }),
  );
  // Trying the current password (Mi perfil): as limited as logging in.
  router.put('/cuenta/contrasena', limit({ name: 'contrasena', max: 10, minutes: 15 }));
  // Signing up and asking for links, per IP: nobody can flood inboxes or try many emails.
  router.post('/cuenta/registro', limit({ name: 'registro', max: 5, minutes: 60 }));
  router.post('/cuenta/verificar', limit({ name: 'verificar', max: 20, minutes: 60 }));
  router.post(
    '/cuenta/reenviar-confirmacion',
    limit({ name: 'reenviar-confirmacion', max: 5, minutes: 60 }),
  );
  router.post('/cuenta/recuperar', limit({ name: 'recuperar', max: 5, minutes: 60 }));
  router.post('/cuenta/restablecer', limit({ name: 'restablecer', max: 10, minutes: 60 }));
  return router;
}

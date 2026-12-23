// All API routes, mounted at /api (GET /api/health is in app.ts: it checks the database on its
// own, outside a request's transaction).
import { Router } from 'express';
import { authenticate } from '../middleware/auth.ts';
import { accountRouter } from './account.routes.ts';
import { adminRouter } from './admin.routes.ts';
import { authRouter } from './auth.routes.ts';
import { broadcastRouter, publicLiveRouter, refereeRouter } from './live.routes.ts';
import { publicRouter } from './public.routes.ts';
import { tournamentsRouter } from './tournaments.routes.ts';

export const apiRouter = Router();

// Every request: who is asking (if anyone logged in).
apiRouter.use(authenticate);
apiRouter.use('/sesion', authRouter);
apiRouter.use('/cuenta', accountRouter);
apiRouter.use('/torneos', tournamentsRouter);
// Transmisión: the organizer's live scoreboards, each table's referee (by its link), and their
// public side (overlay, public page).
apiRouter.use('/transmision', broadcastRouter);
apiRouter.use('/arbitro', refereeRouter);
apiRouter.use('/vivo', publicLiveRouter);
// The tournament's public page (the QR for players and spectators), read only.
apiRouter.use('/publico', publicRouter);
// The superuser's panel: every account and tournament, and the subscriptions by hand.
apiRouter.use('/admin', adminRouter);

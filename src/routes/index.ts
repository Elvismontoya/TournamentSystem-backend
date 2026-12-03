// All API routes, mounted at /api (GET /api/health is in app.ts: it checks the database on its
// own, outside a request's transaction).
import { Router } from 'express';
import { authenticate } from '../middleware/auth.ts';
import { accountRouter } from './account.routes.ts';
import { authRouter } from './auth.routes.ts';
import { tournamentsRouter } from './tournaments.routes.ts';

export const apiRouter = Router();

// Every request: who is asking (if anyone logged in).
apiRouter.use(authenticate);
apiRouter.use('/sesion', authRouter);
apiRouter.use('/cuenta', accountRouter);
apiRouter.use('/torneos', tournamentsRouter);

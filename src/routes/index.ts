// All API routes, mounted at /api.
import { Router } from 'express';
import { authenticate } from '../middleware/auth.ts';
import { accountRouter } from './account.routes.ts';
import { authRouter } from './auth.routes.ts';
import { tournamentsRouter } from './tournaments.routes.ts';

export const apiRouter = Router();

apiRouter.get('/health', (_request, response) => {
  response.json({ status: 'ok' });
});

// Every request: who is asking (if anyone logged in).
apiRouter.use(authenticate);
apiRouter.use('/sesion', authRouter);
apiRouter.use('/cuenta', accountRouter);
apiRouter.use('/torneos', tournamentsRouter);

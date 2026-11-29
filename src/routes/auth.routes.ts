// Session routes, mounted at /api/sesion.
import { Router } from 'express';
import * as controller from '../controllers/auth.controller.ts';
import { requireAuth } from '../middleware/auth.ts';

export const authRouter = Router();

authRouter.post('/', controller.login);
authRouter.delete('/', controller.logout);
authRouter.get('/', requireAuth, controller.me);

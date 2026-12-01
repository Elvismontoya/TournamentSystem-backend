// Session routes, mounted at /api/sesion.
import { Router } from 'express';
import * as controller from '../controllers/auth.controller.ts';
import { requireAuth } from '../middleware/auth.ts';
import { rateLimit } from '../middleware/rateLimit.ts';

export const authRouter = Router();

// 10 tries every 15 minutes per IP and email: enough to mistype, not to guess passwords.
authRouter.post(
  '/',
  rateLimit({
    max: 10,
    minutes: 15,
    key: (request) => {
      const email = (request.body as { email?: unknown } | undefined)?.email;
      return `${request.ip ?? ''}|${typeof email === 'string' ? email.trim().toLowerCase() : ''}`;
    },
  }),
  controller.login,
);
authRouter.delete('/', controller.logout);
authRouter.get('/', requireAuth, controller.me);

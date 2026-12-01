// Account routes, mounted at /api/cuenta. Signing up and asking for links are limited per IP,
// so nobody can flood inboxes or try many emails. The logged-in organizer's own account (Mi
// perfil) is at GET/PATCH /, /contrasena and /sesiones.
import { Router } from 'express';
import * as controller from '../controllers/account.controller.ts';
import * as profile from '../controllers/profile.controller.ts';
import { requireAuth } from '../middleware/auth.ts';
import { rateLimit } from '../middleware/rateLimit.ts';

export const accountRouter = Router();

accountRouter.get('/', requireAuth, profile.show);
accountRouter.patch('/', requireAuth, profile.rename);
// Trying the current password: as limited as logging in.
accountRouter.put(
  '/contrasena',
  requireAuth,
  rateLimit({ max: 10, minutes: 15 }),
  profile.changePassword,
);
accountRouter.delete('/sesiones', requireAuth, profile.logoutOthers);

accountRouter.post('/registro', rateLimit({ max: 5, minutes: 60 }), controller.register);
accountRouter.post('/verificar', rateLimit({ max: 20, minutes: 60 }), controller.verify);
accountRouter.post(
  '/reenviar-confirmacion',
  rateLimit({ max: 5, minutes: 60 }),
  controller.resendVerification,
);
accountRouter.post(
  '/recuperar',
  rateLimit({ max: 5, minutes: 60 }),
  controller.requestPasswordReset,
);
accountRouter.post('/restablecer', rateLimit({ max: 10, minutes: 60 }), controller.resetPassword);

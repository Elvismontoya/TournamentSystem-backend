// Account routes, mounted at /api/cuenta. Signing up, asking for links and changing the password
// are limited (routes/limits.routes.ts). The logged-in organizer's own account (Mi perfil) is
// at GET/PATCH /, /contrasena and /sesiones.
import { Router } from 'express';
import * as controller from '../controllers/account.controller.ts';
import * as profile from '../controllers/profile.controller.ts';
import { requireAuth } from '../middleware/auth.ts';

export const accountRouter = Router();

accountRouter.get('/', requireAuth, profile.show);
accountRouter.patch('/', requireAuth, profile.rename);
accountRouter.put('/contrasena', requireAuth, profile.changePassword);
accountRouter.delete('/sesiones', requireAuth, profile.logoutOthers);

accountRouter.post('/registro', controller.register);
accountRouter.post('/verificar', controller.verify);
accountRouter.post('/reenviar-confirmacion', controller.resendVerification);
accountRouter.post('/recuperar', controller.requestPasswordReset);
accountRouter.post('/restablecer', controller.resetPassword);

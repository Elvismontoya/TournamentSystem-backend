// The superuser's panel, mounted at /api/admin. Only the superuser (anyone else: 404).
import { Router } from 'express';
import * as controller from '../controllers/admin.controller.ts';
import { requireAuth, requireSuperuser } from '../middleware/auth.ts';

export const adminRouter = Router();

adminRouter.use(requireAuth, requireSuperuser);

// The platform's totals.
adminRouter.get('/', controller.summary);
// Every account (?buscar=, ?rol=, ?pagina=), and its subscription activated by hand ({ plan })
// or ended now.
adminRouter.get('/cuentas', controller.accounts);
adminRouter.post('/cuentas/:userId/suscripcion', controller.activate);
adminRouter.delete('/cuentas/:userId/suscripcion', controller.deactivate);
// The account's email confirmed by hand (its link didn't arrive).
adminRouter.post('/cuentas/:userId/confirmar', controller.confirm);
// Every tournament with its owner (?buscar=, ?pagina=); the superuser opens any of them.
adminRouter.get('/torneos', controller.tournaments);

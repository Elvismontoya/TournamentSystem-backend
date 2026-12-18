// The public pages, without a session, read only: the list of every public tournament, and
// each one by its link's code (its QR). Mounted at /api/publico. The organizer's side of the
// link is in tournaments.routes.ts.
import { Router } from 'express';
import * as controller from '../controllers/public.controller.ts';

export const publicRouter = Router();

// Every public tournament (a tournament is public while it has a link).
publicRouter.get('/', controller.publicTournaments);

// The tournament: competitions, groups, brackets, results and program.
publicRouter.get('/:code', controller.publicTournament);
// The tables' live scoreboards (each one follows by its own stream: /api/vivo/:code/eventos).
publicRouter.get('/:code/mesas', controller.publicBoards);

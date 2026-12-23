// Routes: only map URL + method to a controller. Mounted at /api/torneos.
// Every tournament is private: "Mis torneos" needs a session, creating one an active
// subscription (or being the superuser), and seeing or changing a tournament needs to be its
// owner or the superuser (middleware/auth.ts). Once its owner's subscription ends, it is read
// only (it can still be deleted). Its public page for players
// and spectators (by a link the owner makes here) is in public.routes.ts.
import { Router } from 'express';
import * as publicController from '../controllers/public.controller.ts';
import * as controller from '../controllers/tournaments.controller.ts';
import { requireAuth, requireOrganizer, requireOwner } from '../middleware/auth.ts';
import { preloadTournament } from '../repositories/tournament.repository.ts';

export const tournamentsRouter = Router();

// The tournament of the URL is read once, at the start: locked if the request changes it, so
// two changes to the same tournament take turns instead of overwriting each other.
tournamentsRouter.param('tournamentId', (request, _response, next, slug: string) => {
  preloadTournament(slug, request.method !== 'GET').then(() => {
    next();
  }, next);
});

const base = '/:tournamentId';
/** Each category plays its own competition: groups and bracket go under its name. */
const stage = `${base}/categorias/:category`;
/** Only the tournament's owner (or the superuser), logged in. */
const owner = [requireAuth, requireOwner];

tournamentsRouter.get('/', requireAuth, controller.listTournaments);
tournamentsRouter.post('/', requireAuth, requireOrganizer, controller.createTournament);
tournamentsRouter.get(base, owner, controller.getTournament);
tournamentsRouter.delete(base, owner, controller.deleteTournament);

// Settings
tournamentsRouter.put(`${base}/configuracion`, owner, controller.updateSettings);

// The public link (QR): its code, a new one (the old one stops working), or none (not public).
tournamentsRouter.get(`${base}/publico`, owner, publicController.getPublicLink);
tournamentsRouter.post(`${base}/publico`, owner, publicController.renewPublicLink);
tournamentsRouter.delete(`${base}/publico`, owner, publicController.removePublicLink);

// Registration
tournamentsRouter.post(`${base}/participantes`, owner, controller.addPlayer);
// The leagues' registration files (the tournament's template), read by the frontend.
tournamentsRouter.post(`${base}/participantes/planilla`, owner, controller.importSheets);
tournamentsRouter.delete(`${base}/participantes`, owner, controller.removeAllPlayers);
tournamentsRouter.put(`${base}/participantes/:playerId`, owner, controller.updatePlayer);
tournamentsRouter.delete(`${base}/participantes/:playerId`, owner, controller.removePlayer);

// Pairs of doubles and mixed doubles
tournamentsRouter.post(`${base}/parejas`, owner, controller.addPair);
tournamentsRouter.put(`${base}/parejas/:pairId`, owner, controller.updatePair);
tournamentsRouter.delete(`${base}/parejas/:pairId`, owner, controller.removePair);

// Teams (Equipos)
tournamentsRouter.post(`${base}/equipos`, owner, controller.addTeam);
tournamentsRouter.put(`${base}/equipos/:teamId`, owner, controller.updateTeam);
tournamentsRouter.delete(`${base}/equipos/:teamId`, owner, controller.removeTeam);

// Group stage
tournamentsRouter.get(`${stage}/grupos/vista-previa`, owner, controller.previewGroupDraw);
tournamentsRouter.post(`${stage}/grupos/sorteo`, owner, controller.drawGroups);
// Deletes the group draw (and the bracket drawn from it) while no group match has a result.
tournamentsRouter.delete(`${stage}/grupos/sorteo`, owner, controller.deleteGroupDraw);
// A group added by hand (after the draw), with players taken from others or without one.
tournamentsRouter.post(`${stage}/grupos`, owner, controller.addGroup);
tournamentsRouter.put(`${stage}/grupos/:groupIndex/jugadores`, owner, controller.setGroupPlayers);
tournamentsRouter.put(`${stage}/grupos/:groupIndex/desempate`, owner, controller.setTieOrder);
// «Grupos sucesivos»: the next round of groups (or the final group), and deleting the last one.
tournamentsRouter.post(`${stage}/grupos/siguiente-ronda`, owner, controller.drawNextGroupRound);
tournamentsRouter.delete(`${stage}/grupos/siguiente-ronda`, owner, controller.deleteLastGroupRound);
tournamentsRouter.put(
  `${stage}/grupos/:groupIndex/partidos/:matchIndex/sets/:setIndex`,
  owner,
  controller.updateSet,
);
tournamentsRouter.put(
  `${stage}/grupos/:groupIndex/partidos/:matchIndex/marcador`,
  owner,
  controller.updateScore,
);
tournamentsRouter.put(
  `${stage}/grupos/:groupIndex/partidos/:matchIndex/wo`,
  owner,
  controller.setWalkover,
);

// The event's program (one grid of days × time rows × tables for every category), edited from
// a competition, and that competition's code
tournamentsRouter.put(`${stage}/programacion/grilla`, owner, controller.saveProgram);

// Schedule: day, time and table of any match (groups or knockout)
tournamentsRouter.put(`${stage}/programacion`, owner, controller.setMatchSchedule);

// Cards and time-out (A, AR1, AR2, TO) of one side of any match (groups or knockout)
tournamentsRouter.put(`${stage}/tarjetas`, owner, controller.setMatchCards);

// Team encounters (groups or knockout; the body names the encounter): the toss (which team is
// ABC), each team's lineup, doubles and (Copa olímpica) who plays «A o B» / «X o Y», then each
// of its matches (game 0-4)
tournamentsRouter.put(`${stage}/encuentros/sorteo`, owner, controller.setEncounterToss);
tournamentsRouter.put(`${stage}/encuentros/alineacion`, owner, controller.setEncounterLineup);
tournamentsRouter.put(`${stage}/encuentros/dobles`, owner, controller.setEncounterDoubles);
tournamentsRouter.put(`${stage}/encuentros/eleccion`, owner, controller.setEncounterChosen);
tournamentsRouter.put(
  `${stage}/encuentros/partidos/:game/sets/:setIndex`,
  owner,
  controller.setEncounterGameSet,
);
tournamentsRouter.put(
  `${stage}/encuentros/partidos/:game/marcador`,
  owner,
  controller.setEncounterGameScore,
);
tournamentsRouter.put(
  `${stage}/encuentros/partidos/:game/wo`,
  owner,
  controller.setEncounterGameWalkover,
);

// Knockout
tournamentsRouter.post(`${stage}/llaves/sorteo`, owner, controller.drawKnockout);
tournamentsRouter.delete(`${stage}/llaves/sorteo`, owner, controller.deleteKnockoutDraw);
tournamentsRouter.put(`${stage}/llaves/posiciones/:position`, owner, controller.moveKnockoutSlot);
tournamentsRouter.put(
  `${stage}/llaves/rondas/:round/partidos/:matchIndex/sets/:setIndex`,
  owner,
  controller.updateKnockoutSet,
);
tournamentsRouter.put(
  `${stage}/llaves/rondas/:round/partidos/:matchIndex/marcador`,
  owner,
  controller.updateKnockoutScore,
);
tournamentsRouter.put(
  `${stage}/llaves/rondas/:round/partidos/:matchIndex/wo`,
  owner,
  controller.setKnockoutWalkover,
);

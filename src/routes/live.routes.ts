// Transmisión. Mounted at /api/transmision: the live scoreboards of the streamed tables, run
// by the tournament's broadcasters (accounts the organizer shared it with by the broadcast
// link) or by its organizer; and the organizer's side of that link. The service checks who
// asks without reading the whole tournament. Their public side by code is mounted at /api/vivo
// (read only: the overlay and the public page); its stream of changes
// (GET /api/vivo/:code/eventos) is in app.ts, outside a request's transaction.
import { Router } from 'express';
import * as controller from '../controllers/live.controller.ts';
import { requireAuth } from '../middleware/auth.ts';

export const broadcastRouter = Router();

broadcastRouter.use(requireAuth);

// The account's broadcasts, and joining one by its link.
broadcastRouter.get('/', controller.myBroadcasts);
broadcastRouter.post('/unirse', controller.joinBroadcast);

const tournament = '/:tournamentId';
const table = `${tournament}/mesas/:table`;

// The organizer: the broadcast link (renewed or taken away) and who joined by it.
broadcastRouter.get(`${tournament}/acceso`, controller.getAccess);
broadcastRouter.post(`${tournament}/acceso/enlace`, controller.renewInvite);
broadcastRouter.delete(`${tournament}/acceso/enlace`, controller.removeInvite);
broadcastRouter.delete(`${tournament}/acceso/transmisores/:userId`, controller.removeBroadcaster);

// The tournament, read only (its matches by table and time), and every table's scoreboard.
broadcastRouter.get(`${tournament}/torneo`, controller.tournamentForBroadcast);
broadcastRouter.get(tournament, controller.getBroadcast);
// The overlay's design, for every table (the open overlays redraw with it at once).
broadcastRouter.put(`${tournament}/overlay`, controller.setOverlay);
// The table's scoreboard (created, with its code, the first time).
broadcastRouter.put(table, controller.openBoard);
// Stop broadcasting the table (opened by mistake): its scoreboard goes, with its matches and
// links; what they wrote in the tournament stays. Not while a match is being played on it.
broadcastRouter.delete(table, controller.closeBoard);
// A new public code, or a new referee link (the old ones stop working); the referee link taken
// away; and a new referee link for every table (e.g. each morning). The referee links also stop
// working at midnight of the tournament's last day.
broadcastRouter.post(`${table}/codigo`, controller.renewCode);
broadcastRouter.post(`${table}/codigo-arbitro`, controller.renewRefereeCode);
broadcastRouter.delete(`${table}/codigo-arbitro`, controller.removeRefereeCode);
broadcastRouter.post(`${tournament}/codigos-arbitro`, controller.renewAllRefereeCodes);
// The table's YouTube broadcast (its link; null takes it away).
broadcastRouter.put(`${table}/youtube`, controller.setYoutube);
// The match on air: load the next one, or take it off (the table is left with none); and one
// of the table's «Terminados» back on air (to fix its score).
broadcastRouter.post(`${table}/partidos`, controller.loadMatch);
broadcastRouter.delete(`${table}/partido`, controller.removeMatch);
broadcastRouter.post(`${table}/partidos/:matchId/al-aire`, controller.resumeMatch);
// Who serves first, then each point, correction, card or W.O. (and, in doubles, who of the pair
// serves first in a later set); and undoing the last one.
broadcastRouter.put(`${table}/partido/saque`, controller.setServe);
broadcastRouter.post(`${table}/partido/eventos`, controller.addEvent);
broadcastRouter.post(`${table}/partido/siguiente-set`, controller.nextSet);
broadcastRouter.put(`${table}/partido/nombres`, controller.renameMatch);
broadcastRouter.delete(`${table}/partido/eventos/ultimo`, controller.undo);
// A card (or the time-out) given by mistake: its last one of that side (an A takes AR1, AR2).
broadcastRouter.delete(`${table}/partido/tarjetas/:side/:card`, controller.removeCard);

/**
 * The table's referee, by its link (no login: the tablet or phone at the table). Only the match
 * on air: the serve, points, corrections, cards (and taking one off), W.O., next set / end of
 * the match, the names; and loading the next match of the table's queue (the tournament, read
 * only, gives it). Not the links, the YouTube video, other tables, nor taking a match off.
 */
export const refereeRouter = Router();

refereeRouter.get('/:code', controller.refereeBoard);
refereeRouter.get('/:code/torneo', controller.tournamentForReferee);
refereeRouter.post('/:code/partidos', controller.loadMatch);
refereeRouter.put('/:code/partido/saque', controller.setServe);
refereeRouter.post('/:code/partido/eventos', controller.addEvent);
refereeRouter.post('/:code/partido/siguiente-set', controller.nextSet);
refereeRouter.put('/:code/partido/nombres', controller.renameMatch);
refereeRouter.delete('/:code/partido/tarjetas/:side/:card', controller.removeCard);

export const publicLiveRouter = Router();

publicLiveRouter.get('/:code', controller.publicBoard);

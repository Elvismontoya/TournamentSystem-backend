// Transmisión: the organizer's scoreboards (with a session) and their public side (by code):
// the scoreboard as it is, and its stream of changes (Server-Sent Events) for the overlay.
import type { RequestHandler } from 'express';
import { inTransaction } from '../db/context.ts';
import type { Database } from '../db/database.ts';
import type { LiveEvent, LiveServe } from '../domain/liveScore.ts';
import {
  OVERLAY_BACKGROUNDS,
  OVERLAY_CORNERS,
  OVERLAY_FONTS,
  OVERLAY_MARGINS,
  OVERLAY_SHAPES,
  OVERLAY_SIZES,
  overlayColour,
  overlayOption,
} from '../domain/overlayDesign.ts';
import { HttpError } from '../httpError.ts';
import { currentUser } from '../middleware/auth.ts';
import { MATCH_CARDS, type MatchCard } from '../models/tournament.ts';
import * as service from '../services/live.service.ts';
import { watchBoard } from '../services/liveHub.ts';
import {
  body,
  bool,
  int,
  intOrNull,
  intParam,
  side,
  str,
  strList,
  strOrNull,
  textParam,
} from './parse.ts';

const slug = (request: Parameters<RequestHandler>[0]) => textParam(request, 'tournamentId');
const table = (request: Parameters<RequestHandler>[0]) => intParam(request, 'table');

/**
 * The scoreboard a request changes: by the table's referee link (/api/arbitro/:code, no login),
 * or a table of the tournament for one of its broadcasters (/api/transmision, with a session).
 */
function target(
  request: Parameters<RequestHandler>[0],
  response: Parameters<RequestHandler>[1],
): Promise<service.Target> {
  const code = request.params.code;
  if (typeof code === 'string') return service.refereeTarget(code);
  return service.broadcastTarget(slug(request), currentUser(response), table(request));
}

/* ---------- Who runs the broadcast ---------- */

export const myBroadcasts: RequestHandler = async (_request, response) => {
  response.json(await service.myBroadcasts(currentUser(response)));
};

export const joinBroadcast: RequestHandler = async (request, response) => {
  response.json(
    await service.joinBroadcast(str(body(request).code, 'code'), currentUser(response)),
  );
};

export const getAccess: RequestHandler = async (request, response) => {
  response.json(await service.getAccess(slug(request), currentUser(response)));
};

export const renewInvite: RequestHandler = async (request, response) => {
  response.json(await service.renewInvite(slug(request), currentUser(response)));
};

export const removeInvite: RequestHandler = async (request, response) => {
  response.json(await service.removeInvite(slug(request), currentUser(response)));
};

export const removeBroadcaster: RequestHandler = async (request, response) => {
  response.json(
    await service.removeBroadcaster(
      slug(request),
      currentUser(response),
      textParam(request, 'userId'),
    ),
  );
};

export const tournamentForBroadcast: RequestHandler = async (request, response) => {
  response.json(await service.tournamentForBroadcast(slug(request), currentUser(response)));
};

/* ---------- Scoreboards ---------- */

export const getBroadcast: RequestHandler = async (request, response) => {
  response.json(await service.getBroadcast(slug(request), currentUser(response)));
};

export const openBoard: RequestHandler = async (request, response) => {
  response.json(await service.openBoard(await target(request, response)));
};

export const setOverlay: RequestHandler = async (request, response) => {
  const data = body(request);
  response.json(
    await service.setOverlay(slug(request), currentUser(response), {
      corner: overlayOption(str(data.corner, 'corner'), OVERLAY_CORNERS, 'corner'),
      size: overlayOption(str(data.size, 'size'), OVERLAY_SIZES, 'size'),
      base: overlayColour(str(data.base, 'base'), 'base'),
      accent: overlayColour(str(data.accent, 'accent'), 'accent'),
      showMoment: bool(data.showMoment, 'showMoment'),
      showDelegations: bool(data.showDelegations, 'showDelegations'),
      showCards: bool(data.showCards, 'showCards'),
      showSetScores: bool(data.showSetScores, 'showSetScores'),
      shape: overlayOption(str(data.shape, 'shape'), OVERLAY_SHAPES, 'shape'),
      nameFont: overlayOption(str(data.nameFont, 'nameFont'), OVERLAY_FONTS, 'nameFont'),
      uppercase: bool(data.uppercase, 'uppercase'),
      margin: overlayOption(str(data.margin, 'margin'), OVERLAY_MARGINS, 'margin'),
      background: overlayOption(
        str(data.background, 'background'),
        OVERLAY_BACKGROUNDS,
        'background',
      ),
      showServe: bool(data.showServe, 'showServe'),
      showAccentBar: bool(data.showAccentBar, 'showAccentBar'),
    }),
  );
};

export const closeBoard: RequestHandler = async (request, response) => {
  await service.closeBoard(slug(request), currentUser(response), table(request));
  response.sendStatus(204);
};

function players(value: unknown): [string[], string[]] {
  if (!Array.isArray(value) || value.length !== 2) {
    throw new HttpError(400, '«players» debe tener los jugadores de los dos lados.');
  }
  return [strList(value[0], 'players'), strList(value[1], 'players')];
}

/** Two texts, one per side (`field`: the teams, the delegations), or null. */
function pairOrNull(value: unknown, field: string): [string, string] | null {
  if (value === undefined || value === null) return null;
  if (!Array.isArray(value) || value.length !== 2 || !value.every((v) => typeof v === 'string')) {
    throw new HttpError(400, `«${field}» debe tener un texto por cada lado.`);
  }
  const [first = '', second = ''] = value;
  return [first, second];
}

function teams(value: unknown): [string, string] | null {
  if (value === undefined || value === null) return null;
  const list = strList(value, 'teams');
  if (list.length !== 2) throw new HttpError(400, '«teams» debe tener los dos equipos.');
  const [first = '', second = ''] = list;
  return [first, second];
}

export const loadMatch: RequestHandler = async (request, response) => {
  const data = body(request);
  const stage = data.stage === undefined ? 'grupos' : str(data.stage, 'stage');
  if (stage !== 'grupos' && stage !== 'llaves') {
    throw new HttpError(400, '«stage» debe ser "grupos" o "llaves".');
  }
  response.json(
    await service.loadMatch(await target(request, response), {
      reference: strOrNull(data.reference, 'reference'),
      competition: strOrNull(data.competition, 'competition') ?? '',
      phase: strOrNull(data.phase, 'phase') ?? '',
      players: players(data.players),
      delegations: pairOrNull(data.delegations, 'delegations'),
      encounter: strOrNull(data.encounter, 'encounter'),
      teams: teams(data.teams),
      bestOf: intOrNull(data.bestOf, 'bestOf'),
      stage,
    }),
  );
};

export const renameMatch: RequestHandler = async (request, response) => {
  const data = body(request);
  response.json(
    await service.renameMatch(await target(request, response), {
      players: players(data.players),
      delegations: pairOrNull(data.delegations, 'delegations'),
    }),
  );
};

export const removeMatch: RequestHandler = async (request, response) => {
  response.json(await service.removeMatch(await target(request, response)));
};

export const resumeMatch: RequestHandler = async (request, response) => {
  const { matchId } = request.params;
  if (typeof matchId !== 'string') throw new HttpError(400, 'Falta el partido.');
  response.json(await service.resumeMatch(await target(request, response), matchId));
};

export const setServe: RequestHandler = async (request, response) => {
  const data = body(request);
  const serve: LiveServe = {
    side: side(data.side, 'side'),
    server: data.server === undefined ? 0 : side(data.server, 'server'),
    receiver: data.receiver === undefined ? 0 : side(data.receiver, 'receiver'),
  };
  response.json(await service.setServe(await target(request, response), serve));
};

function card(value: unknown): MatchCard {
  const text = str(value, 'card');
  const found = MATCH_CARDS.find((known) => known === text);
  if (!found) throw new HttpError(400, `«card» debe ser ${MATCH_CARDS.join(', ')}.`);
  return found;
}

function event(data: Record<string, unknown>): LiveEvent {
  const type = str(data.type, 'type');
  if (type === 'point') return { type, side: side(data.side, 'side') };
  if (type === 'walkover') return { type, side: side(data.side, 'side') };
  if (type === 'card') return { type, side: side(data.side, 'side'), card: card(data.card) };
  if (type === 'server') return { type, player: side(data.player, 'player') };
  if (type === 'adjust' || type === 'setScore') {
    if (!Array.isArray(data.points) || data.points.length !== 2) {
      throw new HttpError(400, '«points» debe tener los puntos de los dos lados.');
    }
    const points: [number, number] = [int(data.points[0], 'points'), int(data.points[1], 'points')];
    return type === 'adjust' ? { type, points } : { type, set: int(data.set, 'set'), points };
  }
  throw new HttpError(400, '«type» debe ser point, adjust, card, walkover, server o setScore.');
}

export const addEvent: RequestHandler = async (request, response) => {
  response.json(await service.addEvent(await target(request, response), event(body(request))));
};

export const nextSet: RequestHandler = async (request, response) => {
  // «auto»: started by the referee's page after the break between sets.
  const auto = body(request).auto === true;
  response.json(await service.nextSet(await target(request, response), auto));
};

export const removeCard: RequestHandler = async (request, response) => {
  response.json(
    await service.removeCard(
      await target(request, response),
      side(Number(request.params.side), 'side'),
      card(request.params.card),
    ),
  );
};

export const undo: RequestHandler = async (request, response) => {
  response.json(await service.undo(await target(request, response)));
};

export const renewCode: RequestHandler = async (request, response) => {
  response.json(await service.renewCode(await target(request, response)));
};

export const setYoutube: RequestHandler = async (request, response) => {
  response.json(
    await service.setYoutube(await target(request, response), strOrNull(body(request).url, 'url')),
  );
};

export const renewRefereeCode: RequestHandler = async (request, response) => {
  response.json(await service.renewRefereeCode(await target(request, response)));
};

export const removeRefereeCode: RequestHandler = async (request, response) => {
  response.json(await service.removeRefereeCode(await target(request, response)));
};

export const renewAllRefereeCodes: RequestHandler = async (request, response) => {
  response.json(await service.renewAllRefereeCodes(slug(request), currentUser(response)));
};

export const refereeBoard: RequestHandler = async (request, response) => {
  response.json(await service.refereeBoard(textParam(request, 'code')));
};

export const tournamentForReferee: RequestHandler = async (request, response) => {
  response.json(await service.tournamentForReferee(textParam(request, 'code')));
};

export const publicBoard: RequestHandler = async (request, response) => {
  const board = await service.publicBoard(textParam(request, 'code'));
  if (!board) throw new HttpError(404, 'Marcador no encontrado.');
  response.json(board);
};

/** A comment line now and then: proxies (Render's) don't close a quiet connection. */
const HEARTBEAT_MS = 20_000;

/**
 * The scoreboard's changes as they happen (Server-Sent Events), for the overlay and the public
 * page: the whole scoreboard at once, then again after every change. Outside the request's
 * transaction (it stays open for hours): each send reads the scoreboard in its own short one.
 * `null` when the code stops existing (renewed).
 */
export function streamBoard(db: Database): RequestHandler {
  return (request, response) => {
    const code = textParam(request, 'code');
    response.status(200);
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    // no-transform: the compression middleware leaves it alone (it would hold the events back).
    response.setHeader('Cache-Control', 'no-cache, no-transform');
    response.setHeader('Connection', 'keep-alive');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();

    let closed = false;
    // One read at a time; a change during a read reads again once it ends (the newest wins).
    let reading = false;
    let again = false;
    const send = () => {
      if (closed) return;
      if (reading) {
        again = true;
        return;
      }
      reading = true;
      inTransaction(db, () => service.publicBoard(code))
        .then((board) => {
          if (!closed) response.write(`data: ${JSON.stringify(board)}\n\n`);
        })
        .catch((error: unknown) => {
          console.error('No se pudo leer el marcador en vivo:', error);
        })
        .finally(() => {
          reading = false;
          if (again) {
            again = false;
            send();
          }
        });
    };

    const stop = watchBoard(code, send);
    const heartbeat = setInterval(() => {
      response.write(': latido\n\n');
    }, HEARTBEAT_MS);
    request.on('close', () => {
      closed = true;
      clearInterval(heartbeat);
      stop();
    });
    send();
  };
}

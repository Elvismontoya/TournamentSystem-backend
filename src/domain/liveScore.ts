// The live scoreboard of a broadcast match (Transmisión): point by point, only for the stream
// and the public page. It never touches the tournament's results, which are entered as always.
//
// A match on the scoreboard is its settings plus a list of events (a point, a correction of
// the set's score, a card, a W.O.). Everything shown is worked out from that list: the sets,
// the score of the set being played, who serves and who receives. Undoing is taking the last
// event away.
//
// Serving: the referee picks who serves first (and, in doubles, who receives first). The serve
// changes every 2 points, and every point from 10-10. Each set starts with the side that
// received first in the one before. In doubles the server's partner and the receiver's partner
// take turns (server → receiver → server's partner → receiver's partner); in each set the first
// receiver is the player who served to the first server in the set before; and in the deciding
// set, when a side reaches 5 points, the receiving pair changes its order of receiving.

import type { MatchCard } from '../models/tournament.ts';

export type Side = 0 | 1;

/** Points of each side reached to change the receiving order in the deciding set (doubles). */
const DECIDING_SWAP_AT = 5;

export interface LiveMatchRules {
  /** Best of N sets (odd). */
  bestOf: number;
  /** Points to win a set (11). */
  gamePoints: number;
  /** Lead needed to win it (2). */
  winMargin: number;
  /** Two players a side. */
  doubles: boolean;
}

/** Who serves first: picked by the referee before the first point (null until then). */
export interface LiveServe {
  side: Side;
  /** Doubles: which player of that side serves first (0 or 1); 0 in singles. */
  server: Side;
  /** Doubles: which player of the other side receives first (0 or 1); 0 in singles. */
  receiver: Side;
}

export type LiveEvent =
  | { type: 'point'; side: Side }
  /** The referee corrects the score of the set being played. */
  | { type: 'adjust'; points: [number, number] }
  /** A, AR1, AR2 or TO (time-out: one per side and match). */
  | { type: 'card'; side: Side; card: MatchCard }
  /** The match isn't played: `side` wins it. */
  | { type: 'walkover'; side: Side };

/** One player of a match: their side and which of the two (doubles; always 0 in singles). */
export interface LivePlayer {
  side: Side;
  player: Side;
}

export interface LiveState {
  /** Scores of the finished sets, in order. */
  sets: [number, number][];
  /** Score of the set being played (or of none, once the match is over). */
  points: [number, number];
  /** Sets won by each side. */
  setsWon: [number, number];
  /** Who serves the next point and who receives it (null before the serve is picked or after the end). */
  server: LivePlayer | null;
  receiver: LivePlayer | null;
  /** The match is over (sets won or W.O.). */
  finished: boolean;
  winner: Side | null;
  walkover: boolean;
  /** Cards of each side, in order (TO included). */
  cards: [MatchCard[], MatchCard[]];
  /** The serve was picked: points can be scored. */
  started: boolean;
}

export const setsToWinOf = (bestOf: number): number => Math.ceil(bestOf / 2);

/** A set's score is a won set: `side` reached the points with the lead. */
function setWinner(points: [number, number], rules: LiveMatchRules): Side | null {
  for (const side of [0, 1] as const) {
    const own = points[side];
    const other = points[side === 0 ? 1 : 0];
    if (own >= rules.gamePoints && own - other >= rules.winMargin) return side;
  }
  return null;
}

/**
 * Turns of serve played before the next point of a set with this score: one turn every 2
 * points, every point once both sides reach 10 (with 11 points a set).
 */
export function serveTurn(points: [number, number], gamePoints: number): number {
  const deuce = gamePoints - 1;
  const played = points[0] + points[1];
  if (points[0] >= deuce && points[1] >= deuce) return deuce + (played - 2 * deuce);
  return Math.floor(played / 2);
}

const other = (side: Side): Side => (side === 0 ? 1 : 0);

/**
 * Who serves and who receives a point of a set, after `turn` turns of serve. `start` is the
 * set's first server and receiver; `swapTurn` (doubles, deciding set) is the turn during which
 * the receiving pair changed its order, or null.
 */
function serveAt(
  start: { server: LivePlayer; receiver: LivePlayer },
  turn: number,
  doubles: boolean,
  swapTurn: number | null,
): { server: LivePlayer; receiver: LivePlayer } {
  if (!doubles) {
    const side = turn % 2 === 0 ? start.server.side : start.receiver.side;
    return { server: { side, player: 0 }, receiver: { side: other(side), player: 0 } };
  }
  let { server, receiver } = start;
  for (let current = 0; current <= turn; current += 1) {
    if (current > 0) {
      // The receiver serves next; the old server's partner receives.
      [server, receiver] = [receiver, { side: server.side, player: other(server.player) }];
    }
    if (current === swapTurn) receiver = { side: receiver.side, player: other(receiver.player) };
  }
  return { server, receiver };
}

/** First server and receiver of a set: each set swaps who started the one before. */
function setStart(serve: LiveServe, set: number): { server: LivePlayer; receiver: LivePlayer } {
  const server = { side: serve.side, player: serve.server };
  const receiver = { side: other(serve.side), player: serve.receiver };
  return set % 2 === 0 ? { server, receiver } : { server: receiver, receiver: server };
}

/** The scoreboard worked out from the match's rules, its serve and its events. */
export function liveState(
  rules: LiveMatchRules,
  serve: LiveServe | null,
  events: LiveEvent[],
): LiveState {
  const toWin = setsToWinOf(rules.bestOf);
  const sets: [number, number][] = [];
  let points: [number, number] = [0, 0];
  const setsWon: [number, number] = [0, 0];
  const cards: [MatchCard[], MatchCard[]] = [[], []];
  let winner: Side | null = null;
  let walkover = false;
  // Deciding set (doubles): the turn during which a side reached 5 points.
  let swapTurn: number | null = null;

  const closeSetIfWon = () => {
    const won = setWinner(points, rules);
    if (won === null) return;
    sets.push(points);
    setsWon[won] += 1;
    points = [0, 0];
    swapTurn = null;
    if (setsWon[won] >= toWin) winner = won;
  };
  const deciding = () => sets.length === rules.bestOf - 1;
  const markSwap = (turn: number) => {
    if (swapTurn === null && deciding() && Math.max(...points) >= DECIDING_SWAP_AT) {
      swapTurn = turn;
    }
  };

  for (const event of events) {
    if (event.type === 'card') {
      cards[event.side].push(event.card);
      continue;
    }
    if (winner !== null) continue;
    if (event.type === 'walkover') {
      winner = event.side;
      walkover = true;
    } else if (event.type === 'point') {
      points = event.side === 0 ? [points[0] + 1, points[1]] : [points[0], points[1] + 1];
      // The order changes for the next point: the turn it is played in.
      markSwap(serveTurn(points, rules.gamePoints));
      closeSetIfWon();
    } else {
      points = [event.points[0], event.points[1]];
      markSwap(serveTurn(points, rules.gamePoints));
      closeSetIfWon();
    }
  }

  const finished = winner !== null;
  const now =
    serve && !finished
      ? serveAt(
          setStart(serve, sets.length),
          serveTurn(points, rules.gamePoints),
          rules.doubles,
          swapTurn,
        )
      : null;
  return {
    sets,
    points,
    setsWon,
    server: now?.server ?? null,
    receiver: now?.receiver ?? null,
    finished,
    winner,
    walkover,
    cards,
    started: serve !== null,
  };
}

/** Why an event can't be added to the match now (null: it can). */
export function eventRefusal(
  rules: LiveMatchRules,
  serve: LiveServe | null,
  events: LiveEvent[],
  event: LiveEvent,
): string | null {
  const state = liveState(rules, serve, events);
  if (event.type === 'card') {
    if (event.card === 'TO' && state.cards[event.side].includes('TO')) {
      return 'Ese lado ya pidió su tiempo muerto en este partido.';
    }
    return null;
  }
  if (state.finished) return 'El partido ya terminó: deshaz el último cambio para corregirlo.';
  if (event.type === 'walkover') return null;
  if (!state.started) return 'Primero elige quién saca.';
  if (event.type === 'adjust') {
    const [a, b] = event.points;
    if (![a, b].every((value) => Number.isInteger(value) && value >= 0 && value <= 99)) {
      return 'Los puntos deben ser números enteros entre 0 y 99.';
    }
  }
  return null;
}

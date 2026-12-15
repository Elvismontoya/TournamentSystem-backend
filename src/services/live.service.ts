// Transmisión: the live scoreboards of the tables that are streamed. Only for the broadcast
// (the overlay in OBS and the public page): they never change the tournament's results, which
// are entered as always. The organizer (or a referee with the tournament's account) picks a
// table, loads its matches one after another (from the tournament or written by hand) and
// scores them point by point; the overlay and the public page follow by the table's code.

import { randomBytes } from 'node:crypto';
import { afterCommit } from '../db/context.ts';
import {
  eventRefusal,
  liveState,
  type LiveEvent,
  type LiveMatchRules,
  type LiveServe,
  type LiveState,
  type Side,
} from '../domain/liveScore.ts';
import { youtubeVideoId } from '../domain/youtube.ts';
import { HttpError } from '../httpError.ts';
import type { User } from '../models/user.ts';
import * as repo from '../repositories/live.repository.ts';
import { findTournament, preloadTournament } from '../repositories/tournament.repository.ts';
import { tournamentView, type TournamentView } from './tournament.view.ts';
import { boardChanged } from './liveHub.ts';

/** Longest name of a player, team, competition or phase on the scoreboard. */
const NAME_MAX = 120;
const REFERENCE_MAX = 200;
/** Longest delegation of a side ("ANT", "ANTIOQUIA / BOGOTÁ"). */
const DELEGATION_MAX = 40;

export interface LiveMatchView {
  id: string;
  /** 1st, 2nd… match of the table. */
  order: number;
  /** The tournament's match it shows (null: written by hand). */
  reference: string | null;
  /** "U15 · Masculino", "Dobles · U19 · Femenino". */
  competition: string;
  /** "Grupo 3", "Cuartos de final"… */
  phase: string;
  /** Each side's players (two in doubles). */
  players: [string[], string[]];
  /** Each side's delegation ("ANT"; '' if none), shown next to the names; null if not given. */
  delegations: [string, string] | null;
  /** Equipos: the two teams (side 0's first), and the encounter's score on this table. */
  teams: [string, string] | null;
  encounterScore: [number, number] | null;
  rules: LiveMatchRules;
  serve: LiveServe | null;
  state: LiveState;
  /** When each side called its time-out (ISO), or null. */
  timeouts: [string | null, string | null];
  /** The last card given (to show it a moment on air), or null. */
  lastCard: { side: Side; card: string; at: string } | null;
  /** There is something to undo (an event, or the serve picked). */
  canUndo: boolean;
}

export interface BoardView {
  table: number;
  /** Public code: the overlay's and the public page's URL. */
  code: string;
  /** Id of the table's YouTube video (its broadcast), or null. */
  youtube: string | null;
  tournament: string;
  /** The match on air (the last one loaded), or null. */
  current: LiveMatchView | null;
  /** References of the tournament's matches already loaded on this table (the queue skips them). */
  loaded: string[];
}

export interface BroadcastView {
  tournament: string;
  /** The account is the tournament's organizer, or one of its broadcasters. */
  role: 'organizer' | 'broadcaster';
  /** Tables of the tournament. */
  tables: number;
  /** The tables with a scoreboard, in order. */
  boards: BoardView[];
}

/** The match to load on a table. */
export interface LiveMatchInput {
  reference: string | null;
  competition: string;
  phase: string;
  players: [string[], string[]];
  /** Each side's delegation ('' if none); null: not given. */
  delegations: [string, string] | null;
  encounter: string | null;
  teams: [string, string] | null;
  /** Best of N; if missing, the tournament's for the stage. */
  bestOf: number | null;
  /** Which of the tournament's settings sets the sets ("llaves": knockout). */
  stage: 'grupos' | 'llaves';
}

const newCode = (): string => randomBytes(12).toString('base64url');

const NOT_FOUND = 'Torneo no encontrado.';

/** The tournament, if the account is its organizer (else a 404, as the rest of the API). */
async function ownTournament(slug: string, user: User): Promise<repo.LiveTournament> {
  const tournament = await repo.liveTournament(slug);
  if (tournament?.ownerId !== user.id) throw new HttpError(404, NOT_FOUND);
  return tournament;
}

/**
 * The tournament, if the account runs its broadcast: one of its broadcasters, or its organizer
 * (who can do it too). Anyone else gets a 404: the answer doesn't tell which tournaments exist.
 */
async function broadcastTournament(slug: string, user: User): Promise<repo.LiveTournament> {
  const tournament = await repo.liveTournament(slug);
  if (!tournament) throw new HttpError(404, NOT_FOUND);
  if (tournament.ownerId === user.id || (await repo.isBroadcaster(tournament.id, user.id))) {
    return tournament;
  }
  throw new HttpError(404, NOT_FOUND);
}

/* ---------- Who runs the broadcast ---------- */

/** The organizer's side: the broadcast link and who joined by it. */
export interface BroadcastAccess {
  /** Code of the link to share (null: no link, nobody new can join). */
  code: string | null;
  broadcasters: repo.Broadcaster[];
}

async function accessView(tournament: repo.LiveTournament): Promise<BroadcastAccess> {
  return {
    code: await repo.inviteCodeOf(tournament.id),
    broadcasters: await repo.broadcastersOf(tournament.id),
  };
}

export async function getAccess(slug: string, user: User): Promise<BroadcastAccess> {
  return accessView(await ownTournament(slug, user));
}

/** A new broadcast link: the one shared before stops working (those who joined stay). */
export async function renewInvite(slug: string, user: User): Promise<BroadcastAccess> {
  const tournament = await ownTournament(slug, user);
  await repo.setInviteCode(tournament.id, newCode());
  return accessView(tournament);
}

/** No broadcast link: nobody new can join (those who joined stay). */
export async function removeInvite(slug: string, user: User): Promise<BroadcastAccess> {
  const tournament = await ownTournament(slug, user);
  await repo.setInviteCode(tournament.id, null);
  return accessView(tournament);
}

export async function removeBroadcaster(
  slug: string,
  user: User,
  userId: string,
): Promise<BroadcastAccess> {
  const tournament = await ownTournament(slug, user);
  if (!(await repo.removeBroadcaster(tournament.id, userId))) {
    throw new HttpError(404, 'Esa cuenta no está en la transmisión del torneo.');
  }
  return accessView(tournament);
}

/** Opening the broadcast link logged in: the account joins the tournament's broadcast. */
export async function joinBroadcast(
  code: string,
  user: User,
): Promise<{ slug: string; name: string }> {
  const tournament = await repo.tournamentByInvite(code);
  if (!tournament) {
    throw new HttpError(404, 'El enlace de transmisión no existe o ya no está activo.');
  }
  // The organizer already runs everything: nothing to add.
  if (tournament.ownerId !== user.id) await repo.addBroadcaster(tournament.id, user.id);
  return { slug: tournament.slug, name: tournament.name };
}

/** The tournaments the account was shared to run the broadcast of. */
export function myBroadcasts(user: User): Promise<repo.BroadcastListing[]> {
  return repo.broadcastsOf(user.id);
}

/**
 * The tournament as its broadcasters see it (read only): its matches, with their table and
 * time, to load the next one of each table. They can't change anything of it.
 */
export async function tournamentForBroadcast(slug: string, user: User): Promise<TournamentView> {
  await broadcastTournament(slug, user);
  await preloadTournament(slug, false);
  const tournament = findTournament(slug);
  if (!tournament) throw new HttpError(404, NOT_FOUND);
  return tournamentView(tournament);
}

function checkTable(tournament: repo.LiveTournament, table: number): void {
  if (!Number.isInteger(table) || table < 1 || table > tournament.tables) {
    throw new HttpError(400, `La mesa debe ser un número de 1 a ${String(tournament.tables)}.`);
  }
}

const rulesOf = (match: repo.LiveMatchRow): LiveMatchRules => ({
  bestOf: match.bestOf,
  gamePoints: match.gamePoints,
  winMargin: match.winMargin,
  doubles: match.players[0].length === 2,
});

const stateOf = (match: repo.LiveMatchRow, events: repo.StoredEvent[]): LiveState =>
  liveState(
    rulesOf(match),
    match.serve,
    events.map(({ event }) => event),
  );

/** A match as shown, with the encounter's score from the matches before it on the table. */
function matchView(
  match: repo.LiveMatchRow,
  events: repo.StoredEvent[],
  earlier: { match: repo.LiveMatchRow; events: repo.StoredEvent[] }[],
): LiveMatchView {
  const state = stateOf(match, events);
  let encounterScore: [number, number] | null = null;
  if (match.encounter !== null) {
    const score: [number, number] = [0, 0];
    const played = earlier.filter((before) => before.match.encounter === match.encounter);
    for (const winner of [
      ...played.map((before) => stateOf(before.match, before.events).winner),
      state.winner,
    ]) {
      if (winner !== null) score[winner] += 1;
    }
    encounterScore = score;
  }
  const timeouts: [string | null, string | null] = [null, null];
  let lastCard: LiveMatchView['lastCard'] = null;
  for (const { event, at } of events) {
    if (event.type !== 'card') continue;
    if (event.card === 'TO') timeouts[event.side] ??= at;
    lastCard = { side: event.side, card: event.card, at };
  }
  return {
    id: match.id,
    order: match.order,
    reference: match.reference,
    competition: match.competition,
    phase: match.phase,
    players: match.players,
    delegations: match.delegations,
    teams: match.teams,
    encounterScore,
    rules: rulesOf(match),
    serve: match.serve,
    state,
    timeouts,
    lastCard,
    canUndo: events.length > 0 || match.serve !== null,
  };
}

async function boardView(board: repo.BoardRow, tournament: string): Promise<BoardView> {
  const matches = await repo.matchesOf(board.id);
  const current = matches.at(-1) ?? null;
  // Events of the match on air and of the earlier matches of its encounter (its score).
  const earlier = current
    ? matches.filter(
        (match) =>
          match !== current && match.encounter !== null && match.encounter === current.encounter,
      )
    : [];
  const events = await repo.eventsOf([
    ...(current ? [current.id] : []),
    ...earlier.map((m) => m.id),
  ]);
  return {
    table: board.table,
    code: board.code,
    youtube: board.youtube,
    tournament,
    current: current
      ? matchView(
          current,
          events.get(current.id) ?? [],
          earlier.map((match) => ({ match, events: events.get(match.id) ?? [] })),
        )
      : null,
    loaded: matches.flatMap((match) => (match.reference ? [match.reference] : [])),
  };
}

/** Every scoreboard of a tournament (the Transmisión section). */
export async function getBroadcast(slug: string, user: User): Promise<BroadcastView> {
  const tournament = await broadcastTournament(slug, user);
  const boards = await repo.boardsOf(tournament.id);
  return {
    tournament: tournament.name,
    role: tournament.ownerId === user.id ? 'organizer' : 'broadcaster',
    tables: tournament.tables,
    boards: await Promise.all(boards.map((board) => boardView(board, tournament.name))),
  };
}

/** A table's scoreboard, created (with its code) the first time; locked to change it. */
async function boardFor(tournament: repo.LiveTournament, table: number): Promise<repo.BoardRow> {
  checkTable(tournament, table);
  return (
    (await repo.boardAt(tournament.id, table, true)) ??
    (await repo.insertBoard(tournament.id, table, newCode()))
  );
}

/** Runs a change on a table's scoreboard and answers it as it is afterwards. */
async function change(
  slug: string,
  user: User,
  table: number,
  work: (board: repo.BoardRow, tournament: repo.LiveTournament) => Promise<void>,
): Promise<BoardView> {
  const tournament = await broadcastTournament(slug, user);
  const board = await boardFor(tournament, table);
  await work(board, tournament);
  afterCommit(() => {
    boardChanged(board.code);
  });
  return boardView(board, tournament.name);
}

/** The table's scoreboard (created if it had none). */
export function openBoard(slug: string, user: User, table: number): Promise<BoardView> {
  return change(slug, user, table, () => Promise.resolve());
}

function name(value: string, field: string): string {
  const text = value.trim();
  if (text.length === 0) throw new HttpError(400, `Falta ${field}.`);
  if (text.length > NAME_MAX) {
    throw new HttpError(400, `${field} puede tener hasta ${String(NAME_MAX)} caracteres.`);
  }
  return text;
}

function label(value: string, field: string, max = NAME_MAX): string {
  const text = value.trim();
  if (text.length > max)
    throw new HttpError(400, `${field} puede tener hasta ${String(max)} caracteres.`);
  return text;
}

/** Loads a match on the table: it goes on air (the one before stays, for the encounter's score). */
export function loadMatch(
  slug: string,
  user: User,
  table: number,
  input: LiveMatchInput,
): Promise<BoardView> {
  return change(slug, user, table, async (board, tournament) => {
    const [a, b] = input.players;
    if (a.length < 1 || a.length > 2 || a.length !== b.length) {
      throw new HttpError(400, 'Cada lado lleva 1 jugador (o 2 en dobles), los dos lados igual.');
    }
    const bestOf =
      input.bestOf ?? (input.stage === 'llaves' ? tournament.knockoutSets : tournament.groupSets);
    if (!Number.isInteger(bestOf) || bestOf < 1 || bestOf > 9 || bestOf % 2 === 0) {
      throw new HttpError(400, 'Los sets del partido deben ser 1, 3, 5, 7 o 9.');
    }
    const encounter =
      input.encounter === null ? null : label(input.encounter, 'El encuentro', REFERENCE_MAX);
    if ((encounter === null || encounter === '') !== (input.teams === null)) {
      throw new HttpError(400, 'Un partido de equipos lleva su encuentro y los dos equipos.');
    }
    await repo.insertMatch(board.id, {
      reference:
        input.reference === null
          ? null
          : label(input.reference, 'La referencia', REFERENCE_MAX) || null,
      competition: label(input.competition, 'La competencia'),
      phase: label(input.phase, 'La fase'),
      players: [
        a.map((player) => name(player, 'el nombre de un jugador')),
        b.map((player) => name(player, 'el nombre de un jugador')),
      ],
      delegations: input.delegations
        ? [
            label(input.delegations[0], 'La delegación', DELEGATION_MAX),
            label(input.delegations[1], 'La delegación', DELEGATION_MAX),
          ]
        : null,
      encounter: encounter || null,
      teams: input.teams
        ? [
            name(input.teams[0], 'el nombre del equipo'),
            name(input.teams[1], 'el nombre del equipo'),
          ]
        : null,
      bestOf,
      gamePoints: tournament.gamePoints,
      winMargin: tournament.winMargin,
    });
  });
}

/** The match on air, or a 409 if the table has none. */
async function currentMatch(board: repo.BoardRow): Promise<repo.LiveMatchRow> {
  const current = (await repo.matchesOf(board.id)).at(-1);
  if (!current) throw new HttpError(409, 'La mesa no tiene un partido cargado.');
  return current;
}

/** Takes the match on air off the table (loaded by mistake): the one before goes back on air. */
export function removeMatch(slug: string, user: User, table: number): Promise<BoardView> {
  return change(slug, user, table, async (board) => {
    await repo.deleteMatch((await currentMatch(board)).id);
  });
}

/** Who serves first (and, in doubles, who receives first): before the first point. */
export function setServe(
  slug: string,
  user: User,
  table: number,
  serve: LiveServe,
): Promise<BoardView> {
  return change(slug, user, table, async (board) => {
    const match = await currentMatch(board);
    const events = (await repo.eventsOf([match.id])).get(match.id) ?? [];
    if (events.some(({ event }) => event.type !== 'card')) {
      throw new HttpError(409, 'El partido ya empezó: deshaz sus puntos para cambiar el saque.');
    }
    await repo.setServe(match.id, serve);
  });
}

/** A point, a correction of the set's score, a card or a W.O. on the match on air. */
export function addEvent(
  slug: string,
  user: User,
  table: number,
  event: LiveEvent,
): Promise<BoardView> {
  return change(slug, user, table, async (board) => {
    const match = await currentMatch(board);
    const events = (await repo.eventsOf([match.id])).get(match.id) ?? [];
    const refusal = eventRefusal(
      rulesOf(match),
      match.serve,
      events.map((stored) => stored.event),
      event,
    );
    if (refusal) throw new HttpError(409, refusal);
    await repo.insertEvent(match.id, event);
  });
}

/** Undoes the last thing on the match on air: its last event, or else the serve picked. */
export function undo(slug: string, user: User, table: number): Promise<BoardView> {
  return change(slug, user, table, async (board) => {
    const match = await currentMatch(board);
    if (await repo.deleteLastEvent(match.id)) return;
    if (match.serve === null) throw new HttpError(409, 'No hay nada que deshacer.');
    await repo.setServe(match.id, null);
  });
}

/**
 * A new public code for the table: the old overlay and public links stop working (if one was
 * shared by mistake).
 */
export function renewCode(slug: string, user: User, table: number): Promise<BoardView> {
  return change(slug, user, table, async (board) => {
    const old = board.code;
    board.code = newCode();
    await repo.setBoardCode(board.id, board.code);
    afterCommit(() => {
      boardChanged(old);
    });
  });
}

/**
 * The table's YouTube broadcast, from its link (watch?v=…, youtu.be/…, /live/…); null or empty
 * takes it away.
 */
export function setYoutube(
  slug: string,
  user: User,
  table: number,
  link: string | null,
): Promise<BoardView> {
  return change(slug, user, table, async (board) => {
    let id: string | null = null;
    if (link !== null && link.trim() !== '') {
      id = youtubeVideoId(link);
      if (id === null) {
        throw new HttpError(
          400,
          'Ese enlace no es de un video de YouTube. Pega el del directo (youtube.com/live/…, youtu.be/… o youtube.com/watch?v=…).',
        );
      }
    }
    await repo.setBoardYoutube(board.id, id);
    board.youtube = id;
  });
}

/** A scoreboard by its public code (the overlay, the public page), or null. */
export async function publicBoard(code: string): Promise<BoardView | null> {
  const board = await repo.boardByCode(code);
  if (!board) return null;
  const tournament = await repo.liveTournamentById(board.tournamentId);
  return boardView(board, tournament?.name ?? '');
}

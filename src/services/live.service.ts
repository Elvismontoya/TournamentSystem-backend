// Transmisión: the live scoreboards of the tables that are streamed, for the broadcast (the
// overlay in OBS and the public page). A match loaded from the tournament also writes its
// result there: every set closed on the scoreboard («Siguiente set» / «Terminar partido»), a
// correction that reopens it, or a W.O. becomes the match's result in its group or bracket, as
// if entered by hand (and with the same checks). The broadcasters (or the organizer) pick a table, load its matches one
// after another (from the tournament or written by hand) and score them point by point; or
// hand the table's referee link to the tablet at the table, which only scores that table (and
// loads the next match of its queue). The overlay and the public page follow by the table's
// public code.

import { randomBytes } from 'node:crypto';
import { afterCommit } from '../db/context.ts';
import {
  eventRefusal,
  liveState,
  PENALTY_POINTS,
  type LiveEvent,
  type LiveMatchRules,
  type LiveServe,
  type LiveState,
  type Side,
} from '../domain/liveScore.ts';
import { DEFAULT_OVERLAY, type OverlayDesign } from '../domain/overlayDesign.ts';
import { youtubeVideoId } from '../domain/youtube.ts';
import { HttpError } from '../httpError.ts';
import type { MatchCard } from '../models/tournament.ts';
import type { User } from '../models/user.ts';
import * as repo from '../repositories/live.repository.ts';
import { findTournament, preloadTournament } from '../repositories/tournament.repository.ts';
import { checkEditable, tournamentEditable } from './access.service.ts';
import { setResultFromBoard, type BoardResult } from './tournament.service.ts';
import { sharedView, type SharedTournamentView } from './tournament.view.ts';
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
  /**
   * When the set waiting on the scoreboard was won (ISO), or null: the referee's pages start the
   * next one by themselves after the break between sets.
   */
  setOverAt: string | null;
  /** There is something to undo (an event, or the serve picked). */
  canUndo: boolean;
}

export interface BoardView {
  table: number;
  /** Public code: the overlay's and the public page's URL. */
  code: string;
  /**
   * Code of the table's referee link (the tablet at the table): for its broadcasters and its
   * referee; null on the public side.
   */
  refereeCode: string | null;
  /** Id of the table's YouTube video (its broadcast), or null. */
  youtube: string | null;
  tournament: string;
  /** The match on air, or null: none (a new table, or its match taken off). */
  current: LiveMatchView | null;
  /** References of the tournament's matches already loaded on this table (the queue skips them). */
  loaded: string[];
  /**
   * The table's other matches («Terminados»), the last one played first: only for its staff,
   * in the answers that change which match is on air (and the whole broadcast's); the rest
   * leave it out (the list didn't change).
   */
  played?: PlayedMatch[];
  /** The tournament's overlay design: only on the public side (the overlay draws with it). */
  overlay?: OverlayDesign;
  /**
   * Only in the answer to a change that decided something of a tournament's match (a set
   * closed, reopened, a W.O.): whether its result was written in the tournament, and why not.
   */
  saved?: SavedResult;
}

/** A match of the table that is not on air: how it ended (or how it was left). */
export interface PlayedMatch {
  id: string;
  order: number;
  reference: string | null;
  competition: string;
  phase: string;
  players: [string[], string[]];
  teams: [string, string] | null;
  finished: boolean;
  winner: Side | null;
  walkover: boolean;
  /** Its closed sets (each side's points). */
  sets: [number, number][];
}

/** Whether the scoreboard's result was written in the tournament's match. */
export interface SavedResult {
  ok: boolean;
  message: string;
}

export interface BroadcastView {
  tournament: string;
  /** The account is the tournament's organizer (or the superuser), or one of its broadcasters. */
  role: 'organizer' | 'broadcaster';
  /**
   * The organizer's subscription isn't active: the broadcast can be seen, not changed (nor
   * scored by the referees).
   */
  readOnly: boolean;
  /** Tables of the tournament. */
  tables: number;
  /** The tables with a scoreboard, in order. */
  boards: BoardView[];
  /**
   * The tournament's last day, once it is over: its referee links no longer work (the
   * organizer corrects results from the tournament). Null while they work.
   */
  refereeClosedAfter: string | null;
  /** The overlay's design, for every table (the default until one is saved). */
  overlay: OverlayDesign;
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

/**
 * The tournament, if the account is its organizer or the superuser (else a 404, as the rest of
 * the API). `change`: to change it (a 403 once the organizer's subscription isn't active).
 */
async function ownTournament(
  slug: string,
  user: User,
  change = false,
): Promise<repo.LiveTournament> {
  const tournament = await repo.liveTournament(slug);
  if (!tournament || (tournament.ownerId !== user.id && !user.superuser)) {
    throw new HttpError(404, NOT_FOUND);
  }
  if (change) await checkEditable(tournament.ownerId, user);
  return tournament;
}

/**
 * The tournament, if the account runs its broadcast: one of its broadcasters, or its organizer
 * (who can do it too). Anyone else gets a 404: the answer doesn't tell which tournaments exist.
 */
async function broadcastTournament(
  slug: string,
  user: User,
  change = false,
): Promise<repo.LiveTournament> {
  const tournament = await repo.liveTournament(slug);
  if (!tournament) throw new HttpError(404, NOT_FOUND);
  if (
    tournament.ownerId === user.id ||
    user.superuser ||
    (await repo.isBroadcaster(tournament.id, user.id))
  ) {
    if (change) await checkEditable(tournament.ownerId, user);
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
  const tournament = await ownTournament(slug, user, true);
  await repo.setInviteCode(tournament.id, newCode());
  return accessView(tournament);
}

/** No broadcast link: nobody new can join (those who joined stay). */
export async function removeInvite(slug: string, user: User): Promise<BroadcastAccess> {
  const tournament = await ownTournament(slug, user, true);
  await repo.setInviteCode(tournament.id, null);
  return accessView(tournament);
}

export async function removeBroadcaster(
  slug: string,
  user: User,
  userId: string,
): Promise<BroadcastAccess> {
  const tournament = await ownTournament(slug, user, true);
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
export async function tournamentForBroadcast(
  slug: string,
  user: User,
): Promise<SharedTournamentView> {
  await broadcastTournament(slug, user);
  await preloadTournament(slug, false);
  const tournament = findTournament(slug);
  if (!tournament) throw new HttpError(404, NOT_FOUND);
  // Its team isn't the organizer: no documents, no owner, no reasons.
  return sharedView(tournament);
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

/**
 * When the last change of the set's score happened (a point, a correction, or a yellow and red
 * with its points): for a set waiting on the scoreboard, when it was won.
 */
function wonAt(events: repo.StoredEvent[]): string | undefined {
  return events.findLast(
    ({ event }) =>
      event.type === 'point' ||
      event.type === 'adjust' ||
      (event.type === 'card' && PENALTY_POINTS[event.card] > 0),
  )?.at;
}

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
    setOverAt: state.setOver === null ? null : (wonAt(events) ?? null),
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

/** A match off air, as the table's «Terminados» list shows it. */
function playedOf(match: repo.LiveMatchRow, events: repo.StoredEvent[]): PlayedMatch {
  const state = stateOf(match, events);
  return {
    id: match.id,
    order: match.order,
    reference: match.reference,
    competition: match.competition,
    phase: match.phase,
    players: match.players,
    teams: match.teams,
    finished: state.finished,
    winner: state.winner,
    walkover: state.walkover,
    sets: state.sets,
  };
}

/**
 * A table's scoreboard as shown. `staff` (its broadcasters, its referee): with the referee link;
 * the public side (overlay, public page) doesn't get it. `withPlayed`: with the table's other
 * matches («Terminados»), which take reading all their points.
 */
async function boardView(
  board: repo.BoardRow,
  tournament: string,
  staff: boolean,
  withPlayed = false,
): Promise<BoardView> {
  const matches = await repo.matchesOf(board.id);
  const current = matches.find((match) => match.id === board.onAir) ?? null;
  const others = matches.filter((match) => match !== current);
  // Events of the match on air and of the other matches of its encounter (its score).
  const earlier = current
    ? others.filter((match) => match.encounter !== null && match.encounter === current.encounter)
    : [];
  const events = await repo.eventsOf([
    ...(current ? [current.id] : []),
    ...(withPlayed ? others : earlier).map((m) => m.id),
  ]);
  return {
    table: board.table,
    code: board.code,
    refereeCode: staff ? board.refereeCode : null,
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
    ...(withPlayed && staff
      ? {
          played: [...others].reverse().map((match) => playedOf(match, events.get(match.id) ?? [])),
        }
      : {}),
  };
}

/**
 * Every scoreboard of a tournament as the public sees them (its public page by QR): the match
 * on air and each table's video, without the referee links.
 */
export async function publicBoardsOf(slug: string): Promise<BoardView[]> {
  const tournament = await repo.liveTournament(slug);
  if (!tournament) return [];
  const boards = await repo.boardsOf(tournament.id);
  return Promise.all(boards.map((board) => boardView(board, tournament.name, false)));
}

/** Every scoreboard of a tournament (the Transmisión section). */
export async function getBroadcast(slug: string, user: User): Promise<BroadcastView> {
  const tournament = await broadcastTournament(slug, user);
  const boards = await repo.boardsOf(tournament.id);
  return {
    tournament: tournament.name,
    role: tournament.ownerId === user.id || user.superuser ? 'organizer' : 'broadcaster',
    readOnly: !(await tournamentEditable(tournament.ownerId, user)),
    tables: tournament.tables,
    boards: await Promise.all(boards.map((board) => boardView(board, tournament.name, true, true))),
    refereeClosedAfter: refereeLinksClosedAfter(tournament),
    overlay: (await repo.overlayOf(tournament.id)) ?? DEFAULT_OVERLAY,
  };
}

/**
 * Saves the overlay's design (for every table of the tournament) and tells the open overlays,
 * which redraw with it at once (nothing to paste again in OBS).
 */
export async function setOverlay(
  slug: string,
  user: User,
  design: OverlayDesign,
): Promise<OverlayDesign> {
  const tournament = await broadcastTournament(slug, user, true);
  await repo.saveOverlay(tournament.id, design);
  const boards = await repo.boardsOf(tournament.id);
  afterCommit(() => {
    for (const board of boards) boardChanged(board.code);
  });
  return design;
}

/** A table's scoreboard, created (with its codes) the first time; locked to change it. */
async function boardFor(tournament: repo.LiveTournament, table: number): Promise<repo.BoardRow> {
  checkTable(tournament, table);
  return (
    (await repo.boardAt(tournament.id, table, true)) ??
    (await repo.insertBoard(tournament.id, table, newCode(), newCode()))
  );
}

/**
 * The scoreboard a change is made on (locked), its tournament, and who makes it: one of the
 * tournament's broadcasters (or its organizer), or the table's referee by its link (who only
 * scores the match on air and loads the next one of the queue).
 */
export interface Target {
  tournament: repo.LiveTournament;
  board: repo.BoardRow;
  referee: boolean;
}

/** A table of the tournament, for one of its broadcasters (or its organizer). */
export async function broadcastTarget(slug: string, user: User, table: number): Promise<Target> {
  const tournament = await broadcastTournament(slug, user, true);
  return { tournament, board: await boardFor(tournament, table), referee: false };
}

const REFEREE_GONE =
  'Este enlace de árbitro no existe o ya no está activo: pide el nuevo a quien lleva la transmisión.';
const REFEREE_CLOSED =
  'El torneo ya terminó: el enlace de árbitro dejó de funcionar. Los resultados se corrigen desde el torneo.';

/** Today in Colombia (YYYY-MM-DD): the tournaments' dates are local. */
export function colombiaToday(now: Date = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Bogota' }).format(now);
}

/**
 * The day the tournament's referee links stop working after (its last day: the end date, else
 * the start date), when that day is over in Colombia; null while they work (or without dates).
 */
export function refereeLinksClosedAfter(
  tournament: Pick<repo.LiveTournament, 'startDate' | 'endDate'>,
  today: string = colombiaToday(),
): string | null {
  const last = tournament.endDate ?? tournament.startDate;
  return last !== null && today > last ? last : null;
}

/**
 * The table and tournament of a referee link (no login: the link is the key). A 404 once the
 * link is renewed or taken away; a 410 once the tournament is over.
 */
async function refereeBoardOf(
  code: string,
  lock = false,
): Promise<{ board: repo.BoardRow; tournament: repo.LiveTournament }> {
  const board = await repo.boardByRefereeCode(code, lock);
  const tournament = board && (await repo.liveTournamentById(board.tournamentId));
  if (!board || !tournament) throw new HttpError(404, REFEREE_GONE);
  if (refereeLinksClosedAfter(tournament) !== null) throw new HttpError(410, REFEREE_CLOSED);
  return { board, tournament };
}

/** The table of a referee link, to change its scoreboard (locked). */
export async function refereeTarget(code: string): Promise<Target> {
  const { board, tournament } = await refereeBoardOf(code, true);
  await checkEditable(tournament.ownerId, null);
  return { tournament, board, referee: true };
}

/** What only the broadcast's team does (links, the YouTube video, taking a match off). */
function staffOnly(target: Target): void {
  if (target.referee) {
    throw new HttpError(403, 'Eso lo hace quien lleva la transmisión, no el árbitro de la mesa.');
  }
}

/**
 * Runs a change on a table's scoreboard and answers it as it is afterwards (with whether the
 * tournament's result was written, when the change decided something of its match).
 * `withPlayed`: the change moves which match is on air, so the answer brings «Terminados».
 */
async function change(
  target: Target,
  work: (
    board: repo.BoardRow,
    tournament: repo.LiveTournament,
  ) => Promise<SavedResult | null | undefined>,
  withPlayed = false,
): Promise<BoardView> {
  const { board, tournament } = target;
  const saved = await work(board, tournament);
  afterCommit(() => {
    boardChanged(board.code);
  });
  const view = await boardView(board, tournament.name, true, withPlayed);
  return saved ? { ...view, saved } : view;
}

/* ---------- The tournament's result, from the scoreboard ---------- */

/** What the scoreboard decided of a match: its closed sets, or who didn't show up. */
function decidedOf(match: repo.LiveMatchRow, events: repo.StoredEvent[]): BoardResult {
  const state = stateOf(match, events);
  const absent = state.walkover && state.winner !== null ? (state.winner === 0 ? 1 : 0) : null;
  return { bestOf: match.bestOf, sets: absent === null ? state.sets : [], absent };
}

/**
 * The tournament's match a reference names: «competition|g|group|match» or
 * «competition|k|round|match» («t» for the match for 3rd place), and «|game» for a match of a
 * team encounter. Null for one written by hand or not understood.
 */
function matchOfReference(reference: string | null): {
  category: string;
  match: Parameters<typeof setResultFromBoard>[2];
  game: number | null;
} | null {
  const found = /^(.+)\|([gk])\|(\d+|t)\|(\d+)(?:\|(\d+))?$/.exec(reference ?? '');
  if (!found) return null;
  const [, category = '', phase, first = '', second = ''] = found;
  const game = found.at(5);
  const gameIndex = game === undefined ? null : Number(game);
  if (phase === 'g') {
    if (first === 't') return null;
    return {
      category,
      match: { phase: 'groups', groupIndex: Number(first), matchIndex: Number(second) },
      game: gameIndex,
    };
  }
  return {
    category,
    match:
      first === 't'
        ? { phase: 'thirdPlace' }
        : { phase: 'knockout', round: Number(first), matchIndex: Number(second) },
    game: gameIndex,
  };
}

/**
 * Writes what the scoreboard decided of a match loaded from the tournament, if it changed
 * (`before` → `after`): the result of that match in its group or bracket, with the cards of
 * each side. The cards go when a set closes (and with the W.O.), or as soon as they change once
 * the match is over. A refusal (its group closed, the lineup missing…) doesn't stop the
 * scoreboard: it is told in the answer.
 */
async function saveResult(
  tournament: repo.LiveTournament,
  match: repo.LiveMatchRow,
  before: repo.StoredEvent[],
  after: repo.StoredEvent[],
): Promise<SavedResult | null> {
  const target = matchOfReference(match.reference);
  if (!target) return null;
  const result = decidedOf(match, after);
  const now = stateOf(match, after);
  const setsChanged = JSON.stringify(decidedOf(match, before)) !== JSON.stringify(result);
  const cardsChanged = JSON.stringify(stateOf(match, before).cards) !== JSON.stringify(now.cards);
  if (!setsChanged && !(cardsChanged && now.finished)) return null;
  await preloadTournament(tournament.slug, true);
  try {
    setResultFromBoard(tournament.slug, target.category, target.match, target.game, {
      ...result,
      cards: now.cards,
    });
  } catch (error) {
    if (error instanceof HttpError) {
      return { ok: false, message: `No se guardó en el torneo: ${error.message}` };
    }
    throw error;
  }
  return { ok: true, message: 'Resultado guardado en el torneo.' };
}

/** Events of a match as they are now. */
async function eventsNow(match: repo.LiveMatchRow): Promise<repo.StoredEvent[]> {
  return (await repo.eventsOf([match.id])).get(match.id) ?? [];
}

/** The table's scoreboard (created if it had none). */
export function openBoard(target: Target): Promise<BoardView> {
  return change(target, () => Promise.resolve(null), true);
}

const IN_PLAY =
  'La mesa tiene un partido en juego: termínalo o sácalo del aire antes de dejar de transmitirla.';

/**
 * Stops broadcasting a table (opened by mistake, or no longer used): its scoreboard goes with
 * its matches, «Terminados» included, and its overlay and referee links stop working (the
 * overlay and the public page are told: no scoreboard). What its matches already wrote in the
 * tournament stays there. Not while a match with points is being played on it. A table that
 * isn't broadcast is left as it is.
 */
export async function closeBoard(slug: string, user: User, table: number): Promise<void> {
  const tournament = await broadcastTournament(slug, user, true);
  checkTable(tournament, table);
  const board = await repo.boardAt(tournament.id, table, true);
  if (!board) return;
  const current = (await repo.matchesOf(board.id)).find((match) => match.id === board.onAir);
  if (current) {
    const state = stateOf(current, await eventsNow(current));
    const scored = state.sets.length > 0 || state.points[0] + state.points[1] > 0;
    if (scored && !state.finished) throw new HttpError(409, IN_PLAY);
  }
  await repo.deleteBoard(board.id);
  afterCommit(() => {
    boardChanged(board.code);
  });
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

/**
 * Loads a match on the table: it goes on air (the one before goes to «Terminados», and still
 * counts for the encounter's score). The referee only loads the tournament's matches (the next
 * one of the table's queue).
 */
export function loadMatch(target: Target, input: LiveMatchInput): Promise<BoardView> {
  return change(
    target,
    async (board, tournament) => {
      if (target.referee && input.reference === null) {
        throw new HttpError(
          403,
          'El árbitro solo carga el siguiente partido de la cola de su mesa.',
        );
      }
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
      const id = await repo.insertMatch(board.id, {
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
      await repo.setOnAir(board.id, id);
      board.onAir = id;
    },
    true,
  );
}

/** The match on air, or a 409 if the table has none. */
async function currentMatch(board: repo.BoardRow): Promise<repo.LiveMatchRow> {
  const current = (await repo.matchesOf(board.id)).find((match) => match.id === board.onAir);
  if (!current) throw new HttpError(409, 'La mesa no tiene un partido al aire.');
  return current;
}

/**
 * Takes the match on air off the table, which is left with none (no match before comes back):
 * a finished one goes to the table's «Terminados»; one not finished (loaded by mistake) is
 * deleted with its scoreboard, and goes back to the queue. What it already wrote in the
 * tournament stays there.
 */
export function removeMatch(target: Target): Promise<BoardView> {
  staffOnly(target);
  return change(
    target,
    async (board) => {
      const match = await currentMatch(board);
      if (!stateOf(match, await eventsNow(match)).finished) await repo.deleteMatch(match.id);
      await repo.setOnAir(board.id, null);
      board.onAir = null;
    },
    true,
  );
}

/**
 * Puts one of the table's «Terminados» back on air, to fix its score (the one on air, if any,
 * goes to «Terminados»). Only the broadcast's team.
 */
export function resumeMatch(target: Target, matchId: string): Promise<BoardView> {
  staffOnly(target);
  return change(
    target,
    async (board) => {
      const matches = await repo.matchesOf(board.id);
      if (!matches.some((match) => match.id === matchId)) {
        throw new HttpError(404, 'Ese partido ya no está en la mesa.');
      }
      await repo.setOnAir(board.id, matchId);
      board.onAir = matchId;
    },
    true,
  );
}

/**
 * Fixes the names of the match on air (and its delegations), only on the scoreboard: the
 * tournament's players stay as they are. Each side keeps its number of players.
 */
export function renameMatch(
  target: Target,
  input: { players: [string[], string[]]; delegations: [string, string] | null },
): Promise<BoardView> {
  return change(target, async (board) => {
    const match = await currentMatch(board);
    const size = match.players[0].length;
    if (input.players.some((players) => players.length !== size)) {
      throw new HttpError(
        400,
        size === 2 ? 'Cada lado lleva sus 2 jugadores.' : 'Cada lado lleva 1 jugador.',
      );
    }
    const [a, b] = input.players;
    await repo.setMatchNames(
      match.id,
      [
        a.map((player) => name(player, 'el nombre de un jugador')),
        b.map((player) => name(player, 'el nombre de un jugador')),
      ],
      input.delegations
        ? [
            label(input.delegations[0], 'La delegación', DELEGATION_MAX),
            label(input.delegations[1], 'La delegación', DELEGATION_MAX),
          ]
        : null,
    );
  });
}

/** Who serves first (and, in doubles, who receives first): before the first point. */
export function setServe(target: Target, serve: LiveServe): Promise<BoardView> {
  return change(target, async (board) => {
    const match = await currentMatch(board);
    const events = (await repo.eventsOf([match.id])).get(match.id) ?? [];
    if (events.some(({ event }) => event.type !== 'card')) {
      throw new HttpError(409, 'El partido ya empezó: el saque ya no se puede cambiar.');
    }
    await repo.setServe(match.id, serve);
  });
}

/** A point, a correction of the set's score, a card or a W.O. on the match on air. */
export function addEvent(target: Target, event: LiveEvent): Promise<BoardView> {
  return change(target, async (board, tournament) => {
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
    return saveResult(tournament, match, events, await eventsNow(match));
  });
}

/**
 * The next set starts (or the match ends): the finished set, still on the scoreboard as it
 * ended, counts for its winner and the points go back to 0. A 409 while the set is played.
 * `auto`: the referee's page does it by itself after the break (also the set that wins the
 * match: the match ends); nothing is done (no 409) if it was already done (by another device).
 */
export function nextSet(target: Target, auto = false): Promise<BoardView> {
  return change(target, async (board, tournament) => {
    const match = await currentMatch(board);
    const events = (await repo.eventsOf([match.id])).get(match.id) ?? [];
    const state = stateOf(match, events);
    if (auto && state.setOver === null) return undefined;
    // Its side is who won the set left on the scoreboard (any side if there is none: refused).
    const event: LiveEvent = { type: 'nextSet', side: state.setOver ?? 0 };
    const refusal = eventRefusal(
      rulesOf(match),
      match.serve,
      events.map((stored) => stored.event),
      event,
    );
    if (refusal) throw new HttpError(409, refusal);
    await repo.insertEvent(match.id, event);
    return saveResult(tournament, match, events, await eventsNow(match));
  });
}

/** The cards a card takes with it when it goes: an A its AR1 and AR2, an AR1 its AR2. */
const LATER_CARDS: Record<MatchCard, MatchCard[]> = {
  A: ['AR1', 'AR2'],
  AR1: ['AR2'],
  AR2: [],
  TO: [],
};

/**
 * Takes a card (or the time-out) of one side off the match on air, given by mistake: its last
 * one, with the later yellow/reds of that side (an A takes its AR1 and AR2). It leaves the
 * overlay too, and so do the points a yellow and red gave (the tournament's result with them).
 */
export function removeCard(target: Target, side: Side, card: MatchCard): Promise<BoardView> {
  return change(target, async (board, tournament) => {
    const match = await currentMatch(board);
    const events = await eventsNow(match);
    const own = events.filter(
      (stored) => stored.event.type === 'card' && stored.event.side === side,
    );
    const given = own.findLast(
      (stored) => stored.event.type === 'card' && stored.event.card === card,
    );
    if (!given) throw new HttpError(409, 'Esa tarjeta no está en el marcador.');
    const later = own.filter(
      (stored) =>
        stored.order > given.order &&
        stored.event.type === 'card' &&
        LATER_CARDS[card].includes(stored.event.card),
    );
    await repo.deleteEvents(match.id, [given.order, ...later.map((stored) => stored.order)]);
    return saveResult(tournament, match, events, await eventsNow(match));
  });
}

/** Undoes the last thing on the match on air: its last event, or else the serve picked. */
export function undo(target: Target): Promise<BoardView> {
  staffOnly(target);
  return change(target, async (board, tournament) => {
    const match = await currentMatch(board);
    const events = await eventsNow(match);
    if (await repo.deleteLastEvent(match.id)) {
      return saveResult(tournament, match, events, await eventsNow(match));
    }
    if (match.serve === null) throw new HttpError(409, 'No hay nada que deshacer.');
    await repo.setServe(match.id, null);
  });
}

/**
 * A new public code for the table: the old overlay and public links stop working (if one was
 * shared by mistake).
 */
export function renewCode(target: Target): Promise<BoardView> {
  staffOnly(target);
  return change(target, async (board) => {
    const old = board.code;
    board.code = newCode();
    await repo.setBoardCode(board.id, board.code);
    afterCommit(() => {
      boardChanged(old);
    });
  });
}

/**
 * A new referee link for the table (also after taking it away): the old one stops working (a
 * tablet lost, a new referee).
 */
export function renewRefereeCode(target: Target): Promise<BoardView> {
  staffOnly(target);
  return change(target, async (board) => {
    board.refereeCode = newCode();
    await repo.setBoardRefereeCode(board.id, board.refereeCode);
  });
}

/** Takes the table's referee link away: it stops working, and none works until a new one. */
export function removeRefereeCode(target: Target): Promise<BoardView> {
  staffOnly(target);
  return change(target, async (board) => {
    board.refereeCode = null;
    await repo.setBoardRefereeCode(board.id, null);
  });
}

/**
 * A new referee link for every table with a scoreboard (e.g. at the start of each day): every
 * old one stops working, the ones taken away too get a new one.
 */
export async function renewAllRefereeCodes(slug: string, user: User): Promise<BroadcastView> {
  const tournament = await broadcastTournament(slug, user, true);
  for (const board of await repo.boardsOf(tournament.id)) {
    await repo.setBoardRefereeCode(board.id, newCode());
  }
  return getBroadcast(slug, user);
}

/**
 * The table's YouTube broadcast, from its link (watch?v=…, youtu.be/…, /live/…); null or empty
 * takes it away.
 */
export function setYoutube(target: Target, link: string | null): Promise<BoardView> {
  staffOnly(target);
  return change(target, async (board) => {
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
  const view = await boardView(board, tournament?.name ?? '', false);
  return { ...view, overlay: (await repo.overlayOf(board.tournamentId)) ?? DEFAULT_OVERLAY };
}

/* ---------- The table's referee (by its link, no login) ---------- */

/** The referee's table: its scoreboard (a 404 once the link changes, 410 once it's over). */
export async function refereeBoard(code: string): Promise<BoardView> {
  const { board, tournament } = await refereeBoardOf(code);
  return boardView(board, tournament.name, true);
}

/** The tournament, read only, for the referee's queue (the next match of the table). */
export async function tournamentForReferee(code: string): Promise<SharedTournamentView> {
  const { tournament } = await refereeBoardOf(code);
  await preloadTournament(tournament.slug, false);
  const found = findTournament(tournament.slug);
  if (!found) throw new HttpError(404, REFEREE_GONE);
  // A link opened without a session (the tablet at the table): no documents, no owner.
  return sharedView(found);
}

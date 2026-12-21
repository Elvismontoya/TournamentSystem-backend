// The live scoreboards of the broadcast, in PostgreSQL (migration 17). Plain queries: a point
// reads and writes only these tables, never the whole tournament.

import { sql } from '../db/context.ts';
import type { LiveEvent, LiveServe, Side } from '../domain/liveScore.ts';
import type { OverlayDesign } from '../domain/overlayDesign.ts';
import type { MatchCard } from '../models/tournament.ts';

/** What the scoreboards need of their tournament. */
export interface LiveTournament {
  id: string;
  slug: string;
  name: string;
  ownerId: string;
  tables: number;
  /** Best of N: group matches and knockout matches. */
  groupSets: number;
  knockoutSets: number;
  gamePoints: number;
  winMargin: number;
  /** ISO dates (YYYY-MM-DD), or null: the referee links close after the last day. */
  startDate: string | null;
  endDate: string | null;
}

export interface BoardRow {
  id: string;
  tournamentId: string;
  table: number;
  code: string;
  /**
   * Code of the table's referee link (the tablet at the table: scores only this table); null
   * once taken away (until a new one is made).
   */
  refereeCode: string | null;
  /** Id of the table's YouTube video (its broadcast), or null. */
  youtube: string | null;
  /** The match on air (one of the table's), or null: none. */
  onAir: string | null;
}

export interface LiveMatchRow {
  id: string;
  boardId: string;
  order: number;
  reference: string | null;
  competition: string;
  phase: string;
  players: [string[], string[]];
  /** Each side's delegation ('' if none), or null when not given. */
  delegations: [string, string] | null;
  encounter: string | null;
  teams: [string, string] | null;
  bestOf: number;
  gamePoints: number;
  winMargin: number;
  serve: LiveServe | null;
}

/** A stored event, with when it was added (a time-out shows its minute on air). */
export interface StoredEvent {
  order: number;
  event: LiveEvent;
  at: string;
}

/** The new match's data (its order is the next one of the board). */
export interface NewLiveMatch {
  reference: string | null;
  competition: string;
  phase: string;
  players: [string[], string[]];
  delegations: [string, string] | null;
  encounter: string | null;
  teams: [string, string] | null;
  bestOf: number;
  gamePoints: number;
  winMargin: number;
}

const TOURNAMENT = `
  SELECT id, slug, nombre AS name, organizador_id AS "ownerId", mesas AS tables,
         sets_grupo AS "groupSets", sets_llaves AS "knockoutSets",
         puntos_set AS "gamePoints", margen_set AS "winMargin",
         fecha_inicio::text AS "startDate", fecha_fin::text AS "endDate"
  FROM torneos`;

export async function liveTournament(slug: string): Promise<LiveTournament | null> {
  const rows = await sql().query<LiveTournament>(`${TOURNAMENT} WHERE slug = $1`, [slug]);
  return rows.at(0) ?? null;
}

export async function liveTournamentById(id: string): Promise<LiveTournament | null> {
  const rows = await sql().query<LiveTournament>(`${TOURNAMENT} WHERE id = $1`, [id]);
  return rows.at(0) ?? null;
}

/* ---------- Who runs the broadcast ---------- */

/** The account is one of the tournament's broadcasters (shared by the organizer's link). */
export async function isBroadcaster(tournamentId: string, userId: string): Promise<boolean> {
  const rows = await sql().query(
    'SELECT 1 FROM transmisores WHERE torneo_id = $1 AND usuario_id = $2',
    [tournamentId, userId],
  );
  return rows.length > 0;
}

export interface Broadcaster {
  id: string;
  name: string;
  email: string;
  /** When they joined (ISO). */
  since: string;
}

export async function broadcastersOf(tournamentId: string): Promise<Broadcaster[]> {
  return sql().query<Broadcaster>(
    `SELECT u.id, u.nombre AS name, u.email,
            to_char(t.desde AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS since
     FROM transmisores t JOIN usuarios u ON u.id = t.usuario_id
     WHERE t.torneo_id = $1 ORDER BY t.desde, u.nombre`,
    [tournamentId],
  );
}

export async function addBroadcaster(tournamentId: string, userId: string): Promise<void> {
  await sql().query(
    `INSERT INTO transmisores (torneo_id, usuario_id) VALUES ($1, $2)
     ON CONFLICT DO NOTHING`,
    [tournamentId, userId],
  );
}

/** Returns false if the account wasn't one of its broadcasters. */
export async function removeBroadcaster(tournamentId: string, userId: string): Promise<boolean> {
  const rows = await sql().query(
    'DELETE FROM transmisores WHERE torneo_id = $1 AND usuario_id = $2 RETURNING usuario_id',
    [tournamentId, userId],
  );
  return rows.length > 0;
}

/** The tournament's broadcast link code, or null if it has none. */
export async function inviteCodeOf(tournamentId: string): Promise<string | null> {
  const rows = await sql().query<{ code: string }>(
    'SELECT codigo AS code FROM transmision_enlaces WHERE torneo_id = $1',
    [tournamentId],
  );
  return rows.at(0)?.code ?? null;
}

/** Sets the tournament's broadcast link (a new code replaces the old one), or takes it away. */
export async function setInviteCode(tournamentId: string, code: string | null): Promise<void> {
  if (code === null) {
    await sql().query('DELETE FROM transmision_enlaces WHERE torneo_id = $1', [tournamentId]);
    return;
  }
  await sql().query(
    `INSERT INTO transmision_enlaces (torneo_id, codigo) VALUES ($1, $2)
     ON CONFLICT (torneo_id) DO UPDATE SET codigo = excluded.codigo, creado = now()`,
    [tournamentId, code],
  );
}

/** The tournament a broadcast link opens, by its code. */
export async function tournamentByInvite(code: string): Promise<LiveTournament | null> {
  const rows = await sql().query<LiveTournament>(
    `${TOURNAMENT} WHERE id = (SELECT torneo_id FROM transmision_enlaces WHERE codigo = $1)`,
    [code],
  );
  return rows.at(0) ?? null;
}

/** One line of an account's broadcasts. */
export interface BroadcastListing {
  slug: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  location: string;
  tables: number;
}

/** The tournaments an account was shared to run the broadcast of, newest first. */
export async function broadcastsOf(userId: string): Promise<BroadcastListing[]> {
  return sql().query<BroadcastListing>(
    `SELECT t.slug, t.nombre AS name, t.fecha_inicio::text AS "startDate",
            t.fecha_fin::text AS "endDate", t.lugar AS location, t.mesas AS tables
     FROM transmisores x JOIN torneos t ON t.id = x.torneo_id
     WHERE x.usuario_id = $1 ORDER BY x.desde DESC`,
    [userId],
  );
}

/* ---------- Scoreboards ---------- */

const BOARD_COLUMNS = `id, torneo_id AS "tournamentId", mesa AS "table", codigo AS code,
  codigo_arbitro AS "refereeCode", youtube, al_aire AS "onAir"`;
const BOARD = `SELECT ${BOARD_COLUMNS} FROM marcadores`;

export async function boardsOf(tournamentId: string): Promise<BoardRow[]> {
  return sql().query<BoardRow>(`${BOARD} WHERE torneo_id = $1 ORDER BY mesa`, [tournamentId]);
}

/** A table's scoreboard; with `lock`, other changes to it wait until this transaction ends. */
export async function boardAt(
  tournamentId: string,
  table: number,
  lock = false,
): Promise<BoardRow | null> {
  const rows = await sql().query<BoardRow>(
    `${BOARD} WHERE torneo_id = $1 AND mesa = $2${lock ? ' FOR UPDATE' : ''}`,
    [tournamentId, table],
  );
  return rows.at(0) ?? null;
}

export async function boardByCode(code: string): Promise<BoardRow | null> {
  const rows = await sql().query<BoardRow>(`${BOARD} WHERE codigo = $1`, [code]);
  return rows.at(0) ?? null;
}

/** A table's scoreboard by its referee link; with `lock`, as in `boardAt`. */
export async function boardByRefereeCode(code: string, lock = false): Promise<BoardRow | null> {
  const rows = await sql().query<BoardRow>(
    `${BOARD} WHERE codigo_arbitro = $1${lock ? ' FOR UPDATE' : ''}`,
    [code],
  );
  return rows.at(0) ?? null;
}

export async function insertBoard(
  tournamentId: string,
  table: number,
  code: string,
  refereeCode: string,
): Promise<BoardRow> {
  const rows = await sql().query<BoardRow>(
    `INSERT INTO marcadores (torneo_id, mesa, codigo, codigo_arbitro) VALUES ($1, $2, $3, $4)
     RETURNING ${BOARD_COLUMNS}`,
    [tournamentId, table, code, refereeCode],
  );
  const row = rows.at(0);
  if (!row) throw new Error('No se creó el marcador.');
  return row;
}

/* ---------- The overlay's design ---------- */

/** The tournament's overlay design, or null if it never saved one (the default then). */
export async function overlayOf(tournamentId: string): Promise<OverlayDesign | null> {
  const rows = await sql().query<OverlayDesign>(
    `SELECT esquina AS corner, tamano AS size, color_base AS base, color_acento AS accent,
       mostrar_momento AS "showMoment", mostrar_delegaciones AS "showDelegations",
       mostrar_tarjetas AS "showCards", mostrar_sets AS "showSetScores", forma AS shape,
       letra AS "nameFont", mayusculas AS uppercase, margen AS margin, fondo AS background,
       mostrar_saque AS "showServe", mostrar_barra AS "showAccentBar"
     FROM disenos_overlay WHERE torneo_id = $1`,
    [tournamentId],
  );
  return rows.at(0) ?? null;
}

export async function saveOverlay(tournamentId: string, design: OverlayDesign): Promise<void> {
  await sql().query(
    `INSERT INTO disenos_overlay (torneo_id, esquina, tamano, color_base, color_acento,
       mostrar_momento, mostrar_delegaciones, mostrar_tarjetas, mostrar_sets, forma, letra,
       mayusculas, margen, fondo, mostrar_saque, mostrar_barra)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
     ON CONFLICT (torneo_id) DO UPDATE SET esquina = EXCLUDED.esquina, tamano = EXCLUDED.tamano,
       color_base = EXCLUDED.color_base, color_acento = EXCLUDED.color_acento,
       mostrar_momento = EXCLUDED.mostrar_momento,
       mostrar_delegaciones = EXCLUDED.mostrar_delegaciones,
       mostrar_tarjetas = EXCLUDED.mostrar_tarjetas, mostrar_sets = EXCLUDED.mostrar_sets,
       forma = EXCLUDED.forma, letra = EXCLUDED.letra, mayusculas = EXCLUDED.mayusculas,
       margen = EXCLUDED.margen, fondo = EXCLUDED.fondo, mostrar_saque = EXCLUDED.mostrar_saque,
       mostrar_barra = EXCLUDED.mostrar_barra, actualizado = now()`,
    [
      tournamentId,
      design.corner,
      design.size,
      design.base,
      design.accent,
      design.showMoment,
      design.showDelegations,
      design.showCards,
      design.showSetScores,
      design.shape,
      design.nameFont,
      design.uppercase,
      design.margin,
      design.background,
      design.showServe,
      design.showAccentBar,
    ],
  );
}

/** Deletes a table's scoreboard, with its matches and their events (ON DELETE CASCADE). */
export async function deleteBoard(boardId: string): Promise<void> {
  await sql().query('DELETE FROM marcadores WHERE id = $1', [boardId]);
}

export async function setBoardCode(boardId: string, code: string): Promise<void> {
  await sql().query('UPDATE marcadores SET codigo = $2 WHERE id = $1', [boardId, code]);
}

/** The table's referee link: a new code, or null (taken away). */
export async function setBoardRefereeCode(boardId: string, code: string | null): Promise<void> {
  await sql().query('UPDATE marcadores SET codigo_arbitro = $2 WHERE id = $1', [boardId, code]);
}

export async function setBoardYoutube(boardId: string, youtube: string | null): Promise<void> {
  await sql().query('UPDATE marcadores SET youtube = $2 WHERE id = $1', [boardId, youtube]);
}

/** The match the table puts on air (one of its own), or none. */
export async function setOnAir(boardId: string, matchId: string | null): Promise<void> {
  await sql().query('UPDATE marcadores SET al_aire = $2 WHERE id = $1', [boardId, matchId]);
}

interface MatchDbRow {
  id: string;
  boardId: string;
  order: number;
  reference: string | null;
  competition: string;
  phase: string;
  playersA: string[];
  playersB: string[];
  delegations: string[] | null;
  encounter: string | null;
  teams: string[] | null;
  bestOf: number;
  gamePoints: number;
  winMargin: number;
  serveSide: number | null;
  server: number;
  receiver: number;
}

const side = (value: number): Side => (value === 1 ? 1 : 0);

function matchOf(row: MatchDbRow): LiveMatchRow {
  return {
    id: row.id,
    boardId: row.boardId,
    order: row.order,
    reference: row.reference,
    competition: row.competition,
    phase: row.phase,
    players: [row.playersA, row.playersB],
    delegations: row.delegations ? [row.delegations[0] ?? '', row.delegations[1] ?? ''] : null,
    encounter: row.encounter,
    teams: row.teams ? [row.teams[0] ?? '', row.teams[1] ?? ''] : null,
    bestOf: row.bestOf,
    gamePoints: row.gamePoints,
    winMargin: row.winMargin,
    serve:
      row.serveSide === null
        ? null
        : { side: side(row.serveSide), server: side(row.server), receiver: side(row.receiver) },
  };
}

/** A board's matches, in the order they were loaded (the board says which one is on air). */
export async function matchesOf(boardId: string): Promise<LiveMatchRow[]> {
  const rows = await sql().query<MatchDbRow>(
    `SELECT id, marcador_id AS "boardId", orden AS "order", referencia AS reference,
            competencia AS competition, fase AS phase, jugadores_a AS "playersA",
            jugadores_b AS "playersB", delegaciones AS delegations, encuentro AS encounter,
            equipos AS teams,
            mejor_de AS "bestOf", puntos_set AS "gamePoints", margen_set AS "winMargin",
            saca AS "serveSide", sacador AS server, receptor AS receiver
     FROM marcador_partidos WHERE marcador_id = $1 ORDER BY orden`,
    [boardId],
  );
  return rows.map(matchOf);
}

/** A new match on the board (its id): after the ones before it. */
export async function insertMatch(boardId: string, match: NewLiveMatch): Promise<string> {
  const rows = await sql().query<{ id: string }>(
    `INSERT INTO marcador_partidos
       (marcador_id, orden, referencia, competencia, fase, jugadores_a, jugadores_b,
        encuentro, equipos, mejor_de, puntos_set, margen_set, delegaciones)
     VALUES ($1, (SELECT coalesce(max(orden), 0) + 1 FROM marcador_partidos WHERE marcador_id = $1),
             $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING id`,
    [
      boardId,
      match.reference,
      match.competition,
      match.phase,
      match.players[0],
      match.players[1],
      match.encounter,
      match.teams,
      match.bestOf,
      match.gamePoints,
      match.winMargin,
      match.delegations,
    ],
  );
  const row = rows.at(0);
  if (!row) throw new Error('No se cargó el partido.');
  return row.id;
}

/** The names shown on the scoreboard (only the broadcast's: the tournament keeps its own). */
export async function setMatchNames(
  matchId: string,
  players: [string[], string[]],
  delegations: [string, string] | null,
): Promise<void> {
  await sql().query(
    `UPDATE marcador_partidos SET jugadores_a = $2, jugadores_b = $3, delegaciones = $4
     WHERE id = $1`,
    [matchId, players[0], players[1], delegations],
  );
}

export async function deleteMatch(matchId: string): Promise<void> {
  await sql().query('DELETE FROM marcador_partidos WHERE id = $1', [matchId]);
}

export async function setServe(matchId: string, serve: LiveServe | null): Promise<void> {
  await sql().query(
    'UPDATE marcador_partidos SET saca = $2, sacador = $3, receptor = $4 WHERE id = $1',
    [matchId, serve?.side ?? null, serve?.server ?? 0, serve?.receiver ?? 0],
  );
}

interface EventDbRow {
  matchId: string;
  order: number;
  type: 'punto' | 'ajuste' | 'tarjeta' | 'wo' | 'siguiente_set' | 'saque' | 'corregir_set';
  side: number | null;
  card: MatchCard | null;
  points: number[] | null;
  set: number | null;
  at: string;
}

function eventOf(row: EventDbRow): LiveEvent {
  const who = side(row.side ?? 0);
  const points: [number, number] = [row.points?.[0] ?? 0, row.points?.[1] ?? 0];
  if (row.type === 'ajuste') return { type: 'adjust', points };
  if (row.type === 'corregir_set') return { type: 'setScore', set: row.set ?? 0, points };
  if (row.type === 'tarjeta') return { type: 'card', side: who, card: row.card ?? 'A' };
  if (row.type === 'wo') return { type: 'walkover', side: who };
  if (row.type === 'siguiente_set') return { type: 'nextSet', side: who };
  // Its «lado» is the player of the pair who serves first (0 or 1).
  if (row.type === 'saque') return { type: 'server', player: who };
  return { type: 'point', side: who };
}

/** The events of some matches, in order, by match. */
export async function eventsOf(matchIds: string[]): Promise<Map<string, StoredEvent[]>> {
  const byMatch = new Map<string, StoredEvent[]>(matchIds.map((id) => [id, []]));
  if (matchIds.length === 0) return byMatch;
  const rows = await sql().query<EventDbRow>(
    `SELECT partido_id AS "matchId", orden AS "order", tipo AS type, lado AS side,
            tarjeta AS card, puntos AS points, set_numero AS "set", to_char(creado AT TIME ZONE 'UTC',
            'YYYY-MM-DD"T"HH24:MI:SS"Z"') AS at
     FROM marcador_eventos WHERE partido_id = ANY($1::uuid[]) ORDER BY partido_id, orden`,
    [matchIds],
  );
  for (const row of rows) {
    byMatch.get(row.matchId)?.push({ order: row.order, event: eventOf(row), at: row.at });
  }
  return byMatch;
}

const EVENT_TYPE = {
  point: 'punto',
  adjust: 'ajuste',
  card: 'tarjeta',
  walkover: 'wo',
  nextSet: 'siguiente_set',
  server: 'saque',
  setScore: 'corregir_set',
} as const;

/** The «lado» column of an event: its side, or the chosen server (none for a correction). */
function sideColumn(event: LiveEvent): Side | null {
  if (event.type === 'adjust' || event.type === 'setScore') return null;
  return event.type === 'server' ? event.player : event.side;
}

export async function insertEvent(matchId: string, event: LiveEvent): Promise<void> {
  await sql().query(
    `INSERT INTO marcador_eventos (partido_id, orden, tipo, lado, tarjeta, puntos, set_numero)
     VALUES ($1, (SELECT coalesce(max(orden), 0) + 1 FROM marcador_eventos WHERE partido_id = $1),
             $2, $3, $4, $5, $6)`,
    [
      matchId,
      EVENT_TYPE[event.type],
      sideColumn(event),
      event.type === 'card' ? event.card : null,
      event.type === 'adjust' || event.type === 'setScore' ? event.points : null,
      event.type === 'setScore' ? event.set : null,
    ],
  );
}

/** Deletes some of the match's events (by their order). */
export async function deleteEvents(matchId: string, orders: number[]): Promise<void> {
  if (orders.length === 0) return;
  await sql().query(
    'DELETE FROM marcador_eventos WHERE partido_id = $1 AND orden = ANY($2::int[])',
    [matchId, orders],
  );
}

/** Deletes the match's last event. Returns false if it had none. */
export async function deleteLastEvent(matchId: string): Promise<boolean> {
  const rows = await sql().query(
    `DELETE FROM marcador_eventos
     WHERE partido_id = $1
       AND orden = (SELECT max(orden) FROM marcador_eventos WHERE partido_id = $1)
     RETURNING orden`,
    [matchId],
  );
  return rows.length > 0;
}

// Tournaments, in PostgreSQL. A request reads the tournament of its URL once (preload, in the
// router) and the services work on it in memory; saveTournament marks it changed, and its rows
// are written before the request's transaction commits (db/context.ts). Reading it again in
// the same request gives the same object.

import { currentWork, sql } from '../db/context.ts';
import { loadTournamentRows, newLoadedTournament } from '../db/tournamentMapper.ts';
import type { Division, Tournament } from '../models/tournament.ts';

/**
 * Reads a tournament (by its slug) into the unit of work, so findTournament has it. With
 * `lock`, nobody else can change it until this transaction ends: requests that change it take
 * turns, and none overwrites another's change.
 */
export async function preloadTournament(slug: string, lock: boolean): Promise<void> {
  const work = currentWork();
  if (work.tournaments.has(slug)) return;
  work.tournaments.set(slug, await loadTournamentRows(work.sql, slug, lock));
}

/** A tournament already read in this request (preloadTournament), or undefined. */
export function findTournament(slug: string): Tournament | undefined {
  const { tournaments } = currentWork();
  if (!tournaments.has(slug)) {
    throw new Error(`El torneo «${slug}» no se leyó en esta petición (preloadTournament).`);
  }
  return tournaments.get(slug)?.tournament;
}

/** Whether a slug is used by a tournament (to give a new one a free slug). */
export async function slugTaken(slug: string): Promise<boolean> {
  const rows = await sql().query('SELECT 1 FROM torneos WHERE slug = $1', [slug]);
  return rows.length > 0;
}

/** Marks the tournament changed (a new one too): its rows are written before the commit. */
export function saveTournament(tournament: Tournament): void {
  const work = currentWork();
  if (!work.tournaments.get(tournament.id)) {
    work.tournaments.set(tournament.id, newLoadedTournament(tournament));
  }
  work.dirty.add(tournament.id);
}

/** Deletes a tournament read in this request. Returns false if there was none. */
export function deleteTournament(slug: string): boolean {
  const work = currentWork();
  const loaded = work.tournaments.get(slug);
  if (!loaded) return false;
  work.deleted.set(slug, loaded);
  work.tournaments.set(slug, null);
  return true;
}

/** One line of "Mis torneos", straight from the tables (no tournament is read whole). */
export interface TournamentListing {
  slug: string;
  name: string;
  sportId: number;
  formatId: number;
  modalityIds: number[];
  /** Category of each competition, in order (repeated once per division and modality). */
  categoryIds: number[];
  /** The tournament's divisions (Masculino, Femenino or Mixto), as set. */
  divisions: Division[];
  startDate: string | null;
  registered: number;
}

/** An organizer's tournaments, in creation order. */
export async function listTournaments(ownerId: string): Promise<TournamentListing[]> {
  return sql().query<TournamentListing>(
    `SELECT t.slug, t.nombre AS name, t.deporte_id AS "sportId", t.formato_id AS "formatId",
            ARRAY(SELECT modalidad_id FROM torneo_modalidades m WHERE m.torneo_id = t.id
                  ORDER BY m.orden)::int[] AS "modalityIds",
            ARRAY(SELECT categoria_id FROM competencias c WHERE c.torneo_id = t.id
                  ORDER BY c.orden)::int[] AS "categoryIds",
            t.ramas::text[] AS divisions,
            t.fecha_inicio::text AS "startDate",
            (SELECT count(*) FROM inscripciones i WHERE i.torneo_id = t.id)::int AS registered
     FROM torneos t WHERE t.organizador_id = $1 ORDER BY t.creado, t.id`,
    [ownerId],
  );
}

/** How many tournaments an organizer has (the cap on new ones). */
export async function countTournaments(ownerId: string): Promise<number> {
  const rows = await sql().query<{ count: number }>(
    'SELECT count(*)::int AS count FROM torneos WHERE organizador_id = $1',
    [ownerId],
  );
  return rows.at(0)?.count ?? 0;
}

/** What «Mi perfil» shows of an organizer's tournaments, added up. */
export interface TournamentTotals {
  tournaments: number;
  /** Over (torneos.terminado, stored on every save). */
  finished: number;
  /** Players registered in them. */
  players: number;
  /** Matches played in them (torneos.partidos_jugados, stored on every save). */
  matches: number;
}

/** An organizer's tournaments added up, in one query (none is read whole). */
export async function tournamentTotals(ownerId: string): Promise<TournamentTotals> {
  const rows = await sql().query<TournamentTotals>(
    `SELECT count(*)::int AS tournaments,
            count(*) FILTER (WHERE t.terminado)::int AS finished,
            coalesce(sum(t.partidos_jugados), 0)::int AS matches,
            (SELECT count(*) FROM inscripciones i JOIN torneos o ON o.id = i.torneo_id
             WHERE o.organizador_id = $1)::int AS players
     FROM torneos t WHERE t.organizador_id = $1`,
    [ownerId],
  );
  return rows.at(0) ?? { tournaments: 0, finished: 0, players: 0, matches: 0 };
}

/** Whether there is any tournament at all (the example one is made only in an empty base). */
export async function anyTournament(): Promise<boolean> {
  const rows = await sql().query('SELECT 1 FROM torneos LIMIT 1');
  return rows.length > 0;
}

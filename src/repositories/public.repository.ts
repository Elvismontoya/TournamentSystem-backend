// The tournament's public link (the QR for players and spectators): its own code, in
// torneos.codigo_publico (migration 31). Plain queries: the link never reads or writes the
// rest of the tournament.

import { sql } from '../db/context.ts';

/** The tournament's public code, or null: it isn't public. */
export async function publicCodeOf(slug: string): Promise<string | null> {
  const rows = await sql().query<{ code: string | null }>(
    'SELECT codigo_publico AS code FROM torneos WHERE slug = $1',
    [slug],
  );
  return rows.at(0)?.code ?? null;
}

/** A new public code (the old one stops working), or null: not public any more. */
export async function setPublicCode(slug: string, code: string | null): Promise<void> {
  await sql().query('UPDATE torneos SET codigo_publico = $2 WHERE slug = $1', [slug, code]);
}

/** One public tournament of the list of every public tournament. */
export interface PublicListingRow {
  code: string;
  name: string;
  sportId: number;
  startDate: string | null;
  endDate: string | null;
  location: string;
  modalityIds: number[];
  /** Category of each competition, in order (repeated per division and modality). */
  categoryIds: number[];
  registered: number;
  finished: boolean;
  /** Tables with a match on air. */
  onAir: number;
}

/** Most tournaments in the list (the newest first). */
const MAX_LISTED = 300;

/** Every public tournament (with a public code), the newest first. */
export async function publicTournaments(): Promise<PublicListingRow[]> {
  return sql().query<PublicListingRow>(
    `SELECT t.codigo_publico AS code, t.nombre AS name, t.deporte_id AS "sportId",
            t.fecha_inicio::text AS "startDate", t.fecha_fin::text AS "endDate",
            t.lugar AS location,
            ARRAY(SELECT modalidad_id FROM torneo_modalidades m WHERE m.torneo_id = t.id
                  ORDER BY m.orden)::int[] AS "modalityIds",
            ARRAY(SELECT categoria_id FROM competencias c WHERE c.torneo_id = t.id
                  ORDER BY c.orden)::int[] AS "categoryIds",
            (SELECT count(*) FROM inscripciones i WHERE i.torneo_id = t.id)::int AS registered,
            coalesce(t.terminado, false) AS finished,
            (SELECT count(*) FROM marcadores k
              WHERE k.torneo_id = t.id AND k.al_aire IS NOT NULL)::int AS "onAir"
     FROM torneos t WHERE t.codigo_publico IS NOT NULL
     ORDER BY coalesce(t.fecha_inicio, t.creado::date) DESC, t.id
     LIMIT ${String(MAX_LISTED)}`,
  );
}

/** The tournament of a public code, or null. */
export async function slugByPublicCode(code: string): Promise<string | null> {
  const rows = await sql().query<{ slug: string }>(
    'SELECT slug FROM torneos WHERE codigo_publico = $1',
    [code],
  );
  return rows.at(0)?.slug ?? null;
}

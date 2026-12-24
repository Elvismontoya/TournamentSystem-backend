// What the superuser's panel reads: every account (with its role and subscription) and every
// tournament (with its owner), searched and in pages; and the platform's totals.

import { sql } from '../db/context.ts';
import type { Role, Subscription } from '../models/user.ts';
import {
  active,
  activeSubscriptionColumn,
  canOrganizeColumn,
  iso,
} from './subscription.repository.ts';

/** A pattern for ILIKE that finds `text` anywhere (its %, _ and \ taken literally). */
const contains = (text: string) => `%${text.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;

/** The SQL condition of an account's role (`u`: the usuarios table). */
const ROLE_FILTER: Record<Role, string> = {
  superusuario: 'u.superusuario',
  organizador: `NOT u.superusuario
    AND EXISTS (SELECT 1 FROM suscripciones s WHERE s.usuario_id = u.id AND ${active('s')})`,
  visor: `NOT u.superusuario
    AND NOT EXISTS (SELECT 1 FROM suscripciones s WHERE s.usuario_id = u.id AND ${active('s')})`,
};

export interface AccountRow {
  id: string;
  name: string;
  email: string;
  verified: boolean;
  superuser: boolean;
  /** When it signed up (ISO). */
  created: string;
  subscription: Subscription | null;
  /** Tournaments it created. */
  tournaments: number;
  /** Tournaments whose broadcast it was shared. */
  broadcasts: number;
}

const ACCOUNT = `
  SELECT u.id, u.nombre AS name, u.email, u.verificado AS verified, u.superusuario AS superuser,
         ${iso('u.creado')} AS created, ${activeSubscriptionColumn('u.id')} AS subscription,
         (SELECT count(*) FROM torneos t WHERE t.organizador_id = u.id)::int AS tournaments,
         (SELECT count(*) FROM transmisores b WHERE b.usuario_id = u.id)::int AS broadcasts`;

export interface Page<T> {
  items: T[];
  /** How many match the search, in every page. */
  total: number;
}

/** A page from rows that carry the search's total (count(*) OVER ()), without that column. */
function paged<T extends object>(rows: (T & { total: number })[]): Page<T> {
  return {
    items: rows.map((row) => {
      const item: Partial<T & { total: number }> = { ...row };
      delete item.total;
      return item as T;
    }),
    total: rows.at(0)?.total ?? 0,
  };
}

/** Accounts whose name or email has `search`, of a role if given, newest first. */
export async function listAccounts(
  search: string,
  role: Role | null,
  offset: number,
  limit: number,
): Promise<Page<AccountRow>> {
  const rows = await sql().query<AccountRow & { total: number }>(
    `${ACCOUNT}, count(*) OVER ()::int AS total
     FROM usuarios u
     WHERE ($1::text = '' OR u.nombre ILIKE $2 OR u.email ILIKE $2)
       AND ${role ? ROLE_FILTER[role] : 'true'}
     ORDER BY u.creado DESC, u.id
     LIMIT $3 OFFSET $4`,
    [search, contains(search), limit, offset],
  );
  return paged(rows);
}

export async function findAccount(id: string): Promise<AccountRow | undefined> {
  const rows = await sql().query<AccountRow>(`${ACCOUNT} FROM usuarios u WHERE u.id = $1::uuid`, [
    id,
  ]);
  return rows.at(0);
}

/** Marks the account's email confirmed (by the superuser). Returns false if it already was. */
export async function confirmEmail(id: string): Promise<boolean> {
  const rows = await sql().query(
    'UPDATE usuarios SET verificado = true WHERE id = $1::uuid AND NOT verificado RETURNING id',
    [id],
  );
  return rows.length > 0;
}

export interface TournamentRow {
  slug: string;
  name: string;
  startDate: string | null;
  endDate: string | null;
  /** When it was created (ISO). */
  created: string;
  registered: number;
  /** Its public link's code (null: not public). */
  publicCode: string | null;
  owner: { id: string; name: string; email: string };
  /** Its owner's subscription is active (else it is read only). */
  editable: boolean;
}

/** Tournaments whose name, or whose owner's name or email, has `search`, newest first. */
export async function listAllTournaments(
  search: string,
  offset: number,
  limit: number,
): Promise<Page<TournamentRow>> {
  const rows = await sql().query<TournamentRow & { total: number }>(
    `SELECT t.slug, t.nombre AS name, t.fecha_inicio::text AS "startDate",
            t.fecha_fin::text AS "endDate", ${iso('t.creado')} AS created,
            (SELECT count(*) FROM inscripciones i WHERE i.torneo_id = t.id)::int AS registered,
            t.codigo_publico AS "publicCode",
            json_build_object('id', u.id, 'name', u.nombre, 'email', u.email) AS owner,
            ${canOrganizeColumn('u.id')} AS editable,
            count(*) OVER ()::int AS total
     FROM torneos t JOIN usuarios u ON u.id = t.organizador_id
     WHERE ($1::text = '' OR t.nombre ILIKE $2 OR u.nombre ILIKE $2 OR u.email ILIKE $2)
     ORDER BY t.creado DESC, t.id
     LIMIT $3 OFFSET $4`,
    [search, contains(search), limit, offset],
  );
  return paged(rows);
}

/** The platform's totals. */
export interface PlatformTotals {
  accounts: number;
  /** By role. */
  visors: number;
  organizers: number;
  superusers: number;
  tournaments: number;
  /** Tournaments with a public link. */
  publicTournaments: number;
}

export async function platformTotals(): Promise<PlatformTotals> {
  const rows = await sql().query<PlatformTotals>(
    `SELECT (SELECT count(*) FROM usuarios)::int AS accounts,
            (SELECT count(*) FROM usuarios u WHERE ${ROLE_FILTER.visor})::int AS visors,
            (SELECT count(*) FROM usuarios u WHERE ${ROLE_FILTER.organizador})::int AS organizers,
            (SELECT count(*) FROM usuarios u WHERE ${ROLE_FILTER.superusuario})::int AS superusers,
            (SELECT count(*) FROM torneos)::int AS tournaments,
            (SELECT count(*) FROM torneos WHERE codigo_publico IS NOT NULL)::int
              AS "publicTournaments"`,
  );
  const totals = rows.at(0);
  if (!totals) throw new Error('Sin totales.');
  return totals;
}

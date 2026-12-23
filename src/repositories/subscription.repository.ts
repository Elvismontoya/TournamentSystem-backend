// Subscriptions (migration 35), one row per grant: active while «desde» has come and «hasta»
// hasn't (null: never ends). An account has one active at most: a new one ends the others.

import { sql } from '../db/context.ts';
import type { SubscriptionOrigin, SubscriptionPlan } from '../models/user.ts';

/** ISO date (UTC) of a timestamptz column, as the rest of the API gives dates. */
export const iso = (column: string) =>
  `to_char(${column} AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')`;

/** The subscriptions of `alias` (a table of subscriptions) active now. */
export const active = (alias: string) =>
  `${alias}.desde <= now() AND (${alias}.hasta IS NULL OR ${alias}.hasta > now())`;

/**
 * A column with the active subscription of the account `userColumn` (as models/user.ts'
 * Subscription), or null. The one lasting longest, if there were several.
 */
export const activeSubscriptionColumn = (userColumn: string) => `
  (SELECT json_build_object('plan', s.plan, 'since', ${iso('s.desde')},
                            'until', ${iso('s.hasta')}, 'origin', s.origen)
   FROM suscripciones s WHERE s.usuario_id = ${userColumn} AND ${active('s')}
   ORDER BY s.hasta DESC NULLS FIRST LIMIT 1)`;

/** Whether the account `userColumn` can change its tournaments: subscribed, or the superuser. */
export const canOrganizeColumn = (userColumn: string) => `
  (EXISTS (SELECT 1 FROM suscripciones s WHERE s.usuario_id = ${userColumn} AND ${active('s')})
   OR EXISTS (SELECT 1 FROM usuarios su WHERE su.id = ${userColumn} AND su.superusuario))`;

/** Whether the account can change its tournaments (a tournament's owner, by id). */
export async function ownerCanEdit(ownerId: string): Promise<boolean> {
  const rows = await sql().query<{ ok: boolean }>(`SELECT ${canOrganizeColumn('$1::uuid')} AS ok`, [
    ownerId,
  ]);
  return rows.at(0)?.ok ?? false;
}

/** Whether the account ever had a subscription (an ended one too). */
export async function everSubscribed(userId: string): Promise<boolean> {
  const rows = await sql().query('SELECT 1 FROM suscripciones WHERE usuario_id = $1 LIMIT 1', [
    userId,
  ]);
  return rows.length > 0;
}

/**
 * Activates a subscription from now. A monthly or annual one renewing an active one of a set
 * length runs on from where that one ends (nothing paid is lost); after one without end (or
 * none), from now. Any other active one ends now: the new one is the account's only one.
 */
export async function grantSubscription(
  userId: string,
  plan: SubscriptionPlan,
  origin: SubscriptionOrigin,
  grantedBy: string | null,
): Promise<void> {
  await sql().query(
    `WITH current AS (
       SELECT max(s.hasta) AS ends, bool_or(s.hasta IS NULL) AS endless
       FROM suscripciones s WHERE s.usuario_id = $1 AND ${active('s')}
     ),
     added AS (
       INSERT INTO suscripciones (usuario_id, plan, desde, hasta, origen, otorgada_por)
       SELECT $1, $2::plan_suscripcion, now(),
              CASE $2::plan_suscripcion
                WHEN 'sin_vencimiento' THEN NULL
                ELSE (CASE WHEN c.endless THEN now() ELSE coalesce(c.ends, now()) END)
                     + CASE $2::plan_suscripcion WHEN 'mensual' THEN interval '1 month'
                                                 ELSE interval '1 year' END
              END,
              $3::origen_suscripcion, $4::uuid
       FROM current c
       RETURNING id
     )
     UPDATE suscripciones s SET hasta = now()
     WHERE s.usuario_id = $1 AND ${active('s')} AND s.id NOT IN (SELECT id FROM added)`,
    [userId, plan, origin, grantedBy],
  );
}

/** Ends the account's active subscription now. Returns false if it had none. */
export async function endSubscription(userId: string): Promise<boolean> {
  const rows = await sql().query(
    `UPDATE suscripciones s SET hasta = now()
     WHERE s.usuario_id = $1 AND ${active('s')} RETURNING s.id`,
    [userId],
  );
  return rows.length > 0;
}

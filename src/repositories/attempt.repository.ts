// Attempts counted per action and client (logging in, signing up, asking for a link), in the
// intentos table: every backend sharing the database counts on the same row. Only the key's
// hash is kept (the key carries the client's IP and, when it matters, the email).

import { createHash } from 'node:crypto';
import { sql } from '../db/context.ts';

export interface Attempts {
  /** Attempts in the current window, this one included. */
  count: number;
  /** Seconds until the window starts again (at least 1). */
  retryAfter: number;
}

/**
 * Counts one more attempt of `key` in a window of `minutes`: an expired window starts again
 * from this attempt. Atomic, so two backends counting at once don't lose one.
 */
export async function countAttempt(key: string, minutes: number): Promise<Attempts> {
  const rows = await sql().query<Attempts>(
    `INSERT INTO intentos AS i (clave, cantidad, reinicia)
     VALUES ($1, 1, now() + make_interval(mins => $2::int))
     ON CONFLICT (clave) DO UPDATE SET
       cantidad = CASE WHEN i.reinicia <= now() THEN 1 ELSE i.cantidad + 1 END,
       reinicia = CASE WHEN i.reinicia <= now() THEN excluded.reinicia ELSE i.reinicia END
     RETURNING cantidad AS count,
       greatest(1, ceil(extract(epoch FROM reinicia - now())))::int AS "retryAfter"`,
    [createHash('sha256').update(key).digest('hex'), minutes],
  );
  const row = rows.at(0);
  if (!row) throw new Error('No se pudo contar el intento.');
  return row;
}

/** Deletes the windows already over. Returns how many. */
export async function deleteExpiredAttempts(): Promise<number> {
  const gone = await sql().query('DELETE FROM intentos WHERE reinicia < now() RETURNING clave');
  return gone.length;
}

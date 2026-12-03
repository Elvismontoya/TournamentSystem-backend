// The one-time links sent by email (confirm the email, choose a new password), in the
// tokens_cuenta table. Only the token's hash is kept.

import { sql } from '../db/context.ts';

/**
 * A one-time link sent by email: to confirm the account's email ("verify") or to choose a new
 * password ("reset").
 */
export interface AccountToken {
  tokenHash: string;
  userId: string;
  kind: 'verify' | 'reset';
  /** Milliseconds since 1970 (Date.now()). */
  expires: number;
}

export async function saveAccountToken(token: AccountToken): Promise<void> {
  await sql().query(
    'INSERT INTO tokens_cuenta (token_hash, usuario_id, tipo, expira) VALUES ($1, $2, $3, $4)',
    [token.tokenHash, token.userId, token.kind, new Date(token.expires).toISOString()],
  );
}

export async function findAccountToken(hash: string): Promise<AccountToken | undefined> {
  const rows = await sql().query<{ userId: string; kind: AccountToken['kind']; expires: number }>(
    `SELECT usuario_id AS "userId", tipo AS kind,
            (extract(epoch FROM expira) * 1000)::float8 AS expires
     FROM tokens_cuenta WHERE token_hash = $1`,
    [hash],
  );
  const row = rows.at(0);
  return row && { tokenHash: hash, userId: row.userId, kind: row.kind, expires: row.expires };
}

export async function deleteAccountToken(hash: string): Promise<void> {
  await sql().query('DELETE FROM tokens_cuenta WHERE token_hash = $1', [hash]);
}

/** Removes every link of one kind of an account (a new one replaces them). */
export async function deleteAccountTokensOf(
  userId: string,
  kind: AccountToken['kind'],
): Promise<void> {
  await sql().query('DELETE FROM tokens_cuenta WHERE usuario_id = $1 AND tipo = $2', [
    userId,
    kind,
  ]);
}

/** Deletes the links already expired. Returns how many. */
export async function deleteExpiredAccountTokens(): Promise<number> {
  const gone = await sql().query(
    'DELETE FROM tokens_cuenta WHERE expira < now() RETURNING token_hash',
  );
  return gone.length;
}

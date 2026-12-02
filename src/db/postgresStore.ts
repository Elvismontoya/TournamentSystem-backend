// The Store on PostgreSQL (Supabase). Three tables: usuarios, sesiones and torneos. A
// tournament is saved whole as a JSONB document (its groups, bracket, program and cards change
// shape often); its owner and name are columns too, to query them. The tables are created on
// start if they don't exist.
//
// Row level security is on, with no policies: Supabase's public REST API (the anon and
// authenticated keys) can't read or write any row. The backend is the tables' owner (it
// creates them), and an owner isn't bound by RLS, so it works as before.

import type { Tournament } from '../models/tournament.ts';
import type { User } from '../models/user.ts';
import type { AccountToken, Store, StoredSession } from './store.ts';

/** What the Store needs from a database client: pg's Pool and PGlite both have it. */
export interface SqlClient {
  query(text: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
}

/** The rows of a query, typed as the columns it selects. */
async function select<Row>(client: SqlClient, text: string): Promise<Row[]> {
  const { rows } = await client.query(text);
  return rows as Row[];
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS usuarios (
  id            TEXT PRIMARY KEY,
  nombre        TEXT NOT NULL,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  creado        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS sesiones (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  expira     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS sesiones_usuario ON sesiones(usuario_id);
CREATE TABLE IF NOT EXISTS torneos (
  id          TEXT PRIMARY KEY,
  usuario_id  TEXT NOT NULL REFERENCES usuarios(id),
  nombre      TEXT NOT NULL,
  datos       JSONB NOT NULL,
  creado      TIMESTAMPTZ NOT NULL DEFAULT now(),
  actualizado TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS torneos_usuario ON torneos(usuario_id);
ALTER TABLE usuarios ADD COLUMN IF NOT EXISTS verificado BOOLEAN NOT NULL DEFAULT true;
CREATE TABLE IF NOT EXISTS tokens_cuenta (
  token_hash TEXT PRIMARY KEY,
  usuario_id TEXT NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
  tipo       TEXT NOT NULL CHECK (tipo IN ('verify', 'reset')),
  expira     TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS tokens_cuenta_usuario ON tokens_cuenta(usuario_id);
ALTER TABLE usuarios ENABLE ROW LEVEL SECURITY;
ALTER TABLE sesiones ENABLE ROW LEVEL SECURITY;
ALTER TABLE torneos ENABLE ROW LEVEL SECURITY;
ALTER TABLE tokens_cuenta ENABLE ROW LEVEL SECURITY;
`;

/** Creates the tables (if missing) and returns the Store on them. */
export async function postgresStore(client: SqlClient, close: () => Promise<void>): Promise<Store> {
  for (const statement of SCHEMA.split(';').map((text) => text.trim())) {
    if (statement !== '') await client.query(statement);
  }

  return {
    async loadUsers() {
      const rows = await select<{
        id: string;
        nombre: string;
        email: string;
        password_hash: string;
        verificado: boolean;
      }>(
        client,
        'SELECT id, nombre, email, password_hash, verificado FROM usuarios ORDER BY creado, id',
      );
      return rows.map((row) => ({
        id: row.id,
        name: row.nombre,
        email: row.email,
        passwordHash: row.password_hash,
        verified: row.verificado,
      }));
    },

    async loadAccountTokens() {
      const rows = await select<{
        token_hash: string;
        usuario_id: string;
        tipo: 'verify' | 'reset';
        expira: Date | string;
      }>(client, 'SELECT token_hash, usuario_id, tipo, expira FROM tokens_cuenta');
      return rows.map((row) => ({
        tokenHash: row.token_hash,
        userId: row.usuario_id,
        kind: row.tipo,
        expires: new Date(row.expira).getTime(),
      }));
    },

    async saveAccountToken(token: AccountToken) {
      await client.query(
        `INSERT INTO tokens_cuenta (token_hash, usuario_id, tipo, expira) VALUES ($1, $2, $3, $4)
         ON CONFLICT (token_hash) DO NOTHING`,
        [token.tokenHash, token.userId, token.kind, new Date(token.expires).toISOString()],
      );
    },

    async deleteAccountToken(tokenHash: string) {
      await client.query('DELETE FROM tokens_cuenta WHERE token_hash = $1', [tokenHash]);
    },

    async loadTournaments() {
      const rows = await select<{ datos: Tournament | string }>(
        client,
        'SELECT datos FROM torneos ORDER BY creado, id',
      );
      // pg gives JSONB already parsed; some clients give the text.
      return rows.map((row) =>
        typeof row.datos === 'string' ? (JSON.parse(row.datos) as Tournament) : row.datos,
      );
    },

    async loadSessions() {
      const rows = await select<{
        token_hash: string;
        usuario_id: string;
        expira: Date | string;
      }>(client, 'SELECT token_hash, usuario_id, expira FROM sesiones');
      return rows.map((row) => ({
        tokenHash: row.token_hash,
        userId: row.usuario_id,
        expires: new Date(row.expira).getTime(),
      }));
    },

    async saveUser(user: User) {
      await client.query(
        `INSERT INTO usuarios (id, nombre, email, password_hash, verificado)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (id) DO UPDATE
           SET nombre = EXCLUDED.nombre, email = EXCLUDED.email,
               password_hash = EXCLUDED.password_hash, verificado = EXCLUDED.verificado`,
        [user.id, user.name, user.email, user.passwordHash, user.verified],
      );
    },

    async saveTournament(tournament: Tournament) {
      await client.query(
        `INSERT INTO torneos (id, usuario_id, nombre, datos) VALUES ($1, $2, $3, $4::jsonb)
         ON CONFLICT (id) DO UPDATE
           SET usuario_id = EXCLUDED.usuario_id, nombre = EXCLUDED.nombre,
               datos = EXCLUDED.datos, actualizado = now()`,
        [tournament.id, tournament.ownerId, tournament.name, JSON.stringify(tournament)],
      );
    },

    async deleteTournament(id: string) {
      await client.query('DELETE FROM torneos WHERE id = $1', [id]);
    },

    async saveSession(session: StoredSession) {
      await client.query(
        `INSERT INTO sesiones (token_hash, usuario_id, expira) VALUES ($1, $2, $3)
         ON CONFLICT (token_hash) DO UPDATE SET expira = EXCLUDED.expira`,
        [session.tokenHash, session.userId, new Date(session.expires).toISOString()],
      );
    },

    async deleteSession(tokenHash: string) {
      await client.query('DELETE FROM sesiones WHERE token_hash = $1', [tokenHash]);
    },

    async deleteExpiredSessions(now: number) {
      const at = new Date(now).toISOString();
      await client.query('DELETE FROM sesiones WHERE expira < $1', [at]);
      await client.query('DELETE FROM tokens_cuenta WHERE expira < $1', [at]);
    },

    close,
  };
}

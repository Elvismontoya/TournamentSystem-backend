// Where the data is kept for good (PostgreSQL). The repositories work in memory and hand every
// change to a Store, which writes it to the database; on start, the Store gives back everything
// saved. Without a database (development, tests) there is no Store and nothing is written.

import type { Tournament } from '../models/tournament.ts';
import type { User } from '../models/user.ts';

/** A login session as saved: the token's hash (never the token itself). */
export interface StoredSession {
  tokenHash: string;
  userId: string;
  /** Milliseconds since 1970 (Date.now()). */
  expires: number;
}

/**
 * A one-time link sent by email: to confirm the account's email ("verify") or to choose a new
 * password ("reset"). Only the token's hash is kept.
 */
export interface AccountToken {
  tokenHash: string;
  userId: string;
  kind: 'verify' | 'reset';
  /** Milliseconds since 1970 (Date.now()). */
  expires: number;
}

export interface Store {
  loadUsers(): Promise<User[]>;
  loadTournaments(): Promise<Tournament[]>;
  loadSessions(): Promise<StoredSession[]>;
  loadAccountTokens(): Promise<AccountToken[]>;
  saveUser(user: User): Promise<void>;
  saveAccountToken(token: AccountToken): Promise<void>;
  deleteAccountToken(tokenHash: string): Promise<void>;
  saveTournament(tournament: Tournament): Promise<void>;
  deleteTournament(id: string): Promise<void>;
  saveSession(session: StoredSession): Promise<void>;
  deleteSession(tokenHash: string): Promise<void>;
  /** Sessions and email links already expired: deleted from the database. */
  deleteExpiredSessions(now: number): Promise<void>;
  close(): Promise<void>;
}

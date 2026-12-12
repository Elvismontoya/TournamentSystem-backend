// The logged-in organizer's own account (Mi perfil): a summary of it, its name, its password
// and its open sessions. Changing the password asks for the current one, and logs the account
// out of every other device (the one asking stays in).

import { HttpError } from '../httpError.ts';
import { publicUser, type PublicUser, type User } from '../models/user.ts';
import {
  countSessionsOf,
  deleteSessionsOf,
  tokenHash,
} from '../repositories/session.repository.ts';
import { tournamentsOf } from '../repositories/tournament.repository.ts';
import { hashPassword, passwordMatches, saveUser } from '../repositories/user.repository.ts';
import { checkedName, checkedPassword } from './account.service.ts';
import { tournamentView } from './tournament.view.ts';

export interface ProfileSummary {
  /** Tournaments the account created. */
  tournaments: number;
  /** Of them, the ones whose every competition has its champion. */
  finished: number;
  /** Players registered in them. */
  players: number;
  /** Matches already played in them (groups and knockout). */
  matches: number;
  /** Sessions open (this one included). */
  sessions: number;
}

export interface Profile {
  user: PublicUser;
  summary: ProfileSummary;
}

export async function profile(user: User): Promise<Profile> {
  const tournaments = (await tournamentsOf(user.id)).map(tournamentView);
  const competitions = tournaments.flatMap((tournament) => tournament.categories);
  return {
    user: publicUser(user),
    summary: {
      tournaments: tournaments.length,
      finished: tournaments.filter(
        (tournament) =>
          tournament.categories.some((competition) => competition.groupStage) &&
          tournament.categories.every(
            (competition) => competition.finished || competition.registered === 0,
          ),
      ).length,
      players: tournaments.reduce((sum, tournament) => sum + tournament.players.length, 0),
      matches: competitions.reduce(
        (sum, competition) =>
          sum + (competition.groupStage?.played ?? 0) + (competition.knockout?.played ?? 0),
        0,
      ),
      sessions: await countSessionsOf(user.id),
    },
  };
}

/** Renames the account. */
export async function rename(user: User, name: string): Promise<PublicUser> {
  user.name = checkedName(name);
  await saveUser(user);
  return publicUser(user);
}

/**
 * Changes the password: the current one must be right. Every other session is closed (whoever
 * had the account open elsewhere must log in with the new one); this one goes on.
 */
export async function changePassword(
  user: User,
  token: string,
  current: string,
  password: string,
): Promise<{ closed: number }> {
  if (!(await passwordMatches(current, user.passwordHash))) {
    throw new HttpError(400, 'La contraseña actual no es correcta.');
  }
  const checked = checkedPassword(password);
  if (await passwordMatches(checked, user.passwordHash)) {
    throw new HttpError(400, 'La contraseña nueva debe ser distinta de la actual.');
  }
  user.passwordHash = await hashPassword(checked);
  await saveUser(user);
  return { closed: await deleteSessionsOf(user.id, tokenHash(token)) };
}

/** Logs the account out of every other device. */
export async function logoutOthers(user: User, token: string): Promise<{ closed: number }> {
  return { closed: await deleteSessionsOf(user.id, tokenHash(token)) };
}

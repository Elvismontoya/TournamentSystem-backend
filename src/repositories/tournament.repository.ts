// Tournament storage: in memory, and written to the database when there is one (db/setup.ts).
// Without a database it starts with the example tournament and is lost when the server stops.

import {
  EXAMPLE_PLAYERS,
  EXAMPLE_SETTINGS,
  EXAMPLE_TOURNAMENT,
} from '../data/exampleTournament.ts';
import { persist } from '../db/persistence.ts';
import { sortByRanking } from '../domain/players.ts';
import {
  DEFAULT_PROGRAM_MINUTES,
  type CategoryStage,
  type Tournament,
} from '../models/tournament.ts';
import { firstUser } from './user.repository.ts';

const tournaments = new Map<string, Tournament>();

/** The example tournament, owned by the first account. */
function exampleTournament(): Tournament {
  return {
    ...EXAMPLE_TOURNAMENT,
    ownerId: firstUser().id,
    settings: structuredClone(EXAMPLE_SETTINGS),
    players: sortByRanking(EXAMPLE_PLAYERS.map((player) => ({ ...player }))),
    stages: {},
    program: { days: [], minutes: { ...DEFAULT_PROGRAM_MINUTES } },
    eventCodes: {},
  };
}

tournaments.set(EXAMPLE_TOURNAMENT.id, exampleTournament());

/**
 * A tournament read back from the database, ready to use: its groups hold the same Player
 * objects as its players again (saved as JSON they come back as copies, and editing a player
 * relies on them being the same), and a field added after it was saved gets its default.
 */
function revive(saved: Tournament): Tournament {
  // As saved, any field added later may be missing.
  const tournament = saved as Omit<Tournament, 'program' | 'eventCodes'> &
    Partial<Pick<Tournament, 'program' | 'eventCodes'>>;
  const byId = new Map(tournament.players.map((player) => [player.id, player]));
  for (const stage of Object.values(tournament.stages) as (Partial<CategoryStage> | undefined)[]) {
    if (!stage) continue;
    stage.schedule ??= {};
    stage.cards ??= {};
    for (const group of stage.groups ?? []) {
      group.players = group.players.map((player) => byId.get(player.id) ?? player);
    }
  }
  return {
    ...tournament,
    program: tournament.program ?? { days: [], minutes: { ...DEFAULT_PROGRAM_MINUTES } },
    eventCodes: tournament.eventCodes ?? {},
  };
}

/** Replaces the tournaments with the saved ones (none saved yet: the example one). */
export function replaceTournaments(saved: Tournament[]): void {
  tournaments.clear();
  for (const tournament of saved) tournaments.set(tournament.id, revive(tournament));
  if (saved.length === 0) saveTournament(exampleTournament());
}

export function findTournament(id: string): Tournament | undefined {
  return tournaments.get(id);
}

/** The tournaments of an organizer, in creation order. */
export function listTournaments(ownerId: string): Tournament[] {
  return [...tournaments.values()].filter((tournament) => tournament.ownerId === ownerId);
}

export function saveTournament(tournament: Tournament): void {
  tournaments.set(tournament.id, tournament);
  persist((store) => store.saveTournament(tournament));
}

/** Returns false if there was no tournament with that id. */
export function deleteTournament(id: string): boolean {
  if (!tournaments.delete(id)) return false;
  persist((store) => store.deleteTournament(id));
  return true;
}

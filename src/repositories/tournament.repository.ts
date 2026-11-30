// Tournament storage. For now an in-memory map seeded with the example tournament: data is
// lost when the server restarts. Replace these functions with Sequelize queries (Supabase)
// keeping the same signatures, and the services won't need to change.

import {
  EXAMPLE_PLAYERS,
  EXAMPLE_SETTINGS,
  EXAMPLE_TOURNAMENT,
} from '../data/exampleTournament.ts';
import { sortByRanking } from '../domain/players.ts';
import { DEFAULT_PROGRAM_MINUTES, type Tournament } from '../models/tournament.ts';
import { firstUser } from './user.repository.ts';

const tournaments = new Map<string, Tournament>();

function seed(): void {
  tournaments.set(EXAMPLE_TOURNAMENT.id, {
    ...EXAMPLE_TOURNAMENT,
    // The example belongs to the first account.
    ownerId: firstUser().id,
    settings: structuredClone(EXAMPLE_SETTINGS),
    players: sortByRanking(EXAMPLE_PLAYERS.map((player) => ({ ...player }))),
    stages: {},
    program: { days: [], minutes: { ...DEFAULT_PROGRAM_MINUTES } },
    eventCodes: {},
  });
}
seed();

export function findTournament(id: string): Tournament | undefined {
  return tournaments.get(id);
}

/** The tournaments of an organizer, in creation order. */
export function listTournaments(ownerId: string): Tournament[] {
  return [...tournaments.values()].filter((tournament) => tournament.ownerId === ownerId);
}

export function saveTournament(tournament: Tournament): void {
  tournaments.set(tournament.id, tournament);
}

/** Returns false if there was no tournament with that id. */
export function deleteTournament(id: string): boolean {
  return tournaments.delete(id);
}

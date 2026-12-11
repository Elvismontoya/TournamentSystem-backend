// Teams (Equipos): the systems an encounter between two teams is played with, who can make a
// team, the teams a federation's list forms by itself (column TEAM: players of the same
// delegation, category and code), their names, and who plays each match of an encounter from
// the lineup the captains hand in. Pure functions: no UI, no database, no HTTP.

import type { TeamLineup } from './groupStage.ts';
import { delegationsOfPlayers, nameKey, type Gender, type Player } from './players.ts';

/**
 * How an encounter is played (5 matches; the first team to win 3 wins it):
 * - Olímpico: A–X, B–Y, doubles (C with A or B – Z with X or Y), A or B–Z, C–X or Y (who plays
 *   «A o B» and «X o Y» is entered by the referee, like the doubles).
 * - Olímpico modificado: doubles first, then A–X, B–Y, A–Y, B–X.
 * - Corbillon: A–X, B–Y, doubles (any two of each team), A–Y, B–X.
 */
export const TEAM_SYSTEMS = ['olimpico', 'olimpico-modificado', 'corbillon'] as const;
export type TeamSystem = (typeof TEAM_SYSTEMS)[number];

export const DEFAULT_TEAM_SYSTEM: TeamSystem = 'olimpico';

export const TEAM_SYSTEM_NAME: Record<TeamSystem, string> = {
  olimpico: 'Copa olímpica',
  'olimpico-modificado': 'Copa olímpica modificada',
  corbillon: 'Copa Corbillon',
};

export function isTeamSystem(value: unknown): value is TeamSystem {
  return (TEAM_SYSTEMS as readonly unknown[]).includes(value);
}

/**
 * Players of a team: at least `min` and at most `max`; `positions` of them play each encounter
 * (A, B, C / X, Y, Z; A, B / X, Y in Corbillon), and the team's ranking is the sum of that many
 * best rankings.
 */
export function teamSize(system: TeamSystem): { min: number; max: number; positions: number } {
  return system === 'corbillon'
    ? { min: 2, max: 4, positions: 2 }
    : { min: 3, max: 4, positions: 3 };
}

/** Letters of each side's positions. */
export const POSITION_LETTERS: [readonly string[], readonly string[]] = [
  ['A', 'B', 'C'],
  ['X', 'Y', 'Z'],
];

/* ---------- Who can make a team ---------- */

/** What the team rules need of a player. */
type TeamPlayer = Pick<Player, 'name' | 'gender'>;

/**
 * Why these players can't be a team of the system, or null when they can: as many as the
 * system allows, all with a gender and the same one (men's and women's teams are apart).
 */
export function teamProblem(system: TeamSystem, members: TeamPlayer[]): string | null {
  const { min, max } = teamSize(system);
  const name = TEAM_SYSTEM_NAME[system];
  if (members.length < min || members.length > max) {
    return `en la ${name} un equipo tiene de ${String(min)} a ${String(max)} jugadores (hay ${String(members.length)})`;
  }
  const missing = members.find((player) => player.gender === null);
  if (missing) return `falta el género (F o M) de ${missing.name}`;
  const genders = new Set(members.map((player) => player.gender));
  if (genders.size > 1) return 'un equipo es de hombres o de mujeres (no hay equipos mixtos)';
  return null;
}

/** A team code as stored: trimmed, uppercase and without spaces; null if empty. */
export function teamLabelOf(text: string | null | undefined): string | null {
  const label = (text ?? '').replace(/\s+/g, '').toLocaleUpperCase('es');
  return label === '' ? null : label;
}

/** A player of the list with a team code (`item` is whatever the caller needs back). */
export interface LabeledTeamPlayer<T> {
  item: T;
  name: string;
  delegation: string;
  gender: Gender | null;
  /** Own category (the one of the list). */
  category: string;
  label: string;
}

/** A team formed by its code. */
export interface LabeledTeam<T> {
  category: string;
  label: string;
  members: T[];
}

/**
 * The teams the codes form: the players of the same delegation, own category and code. A code
 * whose players can't be a team (too few or too many for the system, or men and women
 * together) forms none, and is told in `warnings` (it never blocks an import): that team is
 * made by hand.
 */
export function teamsFromLabels<T>(
  system: TeamSystem,
  players: LabeledTeamPlayer<T>[],
): { teams: LabeledTeam<T>[]; warnings: string[] } {
  const groups = new Map<string, LabeledTeamPlayer<T>[]>();
  for (const player of players) {
    const key = `${nameKey(player.delegation)}|${player.category}|${player.label}`;
    groups.set(key, [...(groups.get(key) ?? []), player]);
  }
  const teams: LabeledTeam<T>[] = [];
  const warnings: string[] = [];
  for (const group of groups.values()) {
    const first = group.at(0);
    if (!first) continue;
    const problem = teamProblem(system, group);
    if (problem) {
      const names = group.map((player) => player.name).join(', ');
      warnings.push(
        `Equipo ${first.label} de ${first.delegation || 'sin delegación'} (${first.category}: ${names}): ${problem}; no se forma el equipo.`,
      );
      continue;
    }
    teams.push({
      category: first.category,
      label: first.label,
      members: group.map((player) => player.item),
    });
  }
  return { teams, warnings };
}

/* ---------- Names ---------- */

/** What naming needs of a team. */
export interface NamedTeam {
  id: string;
  label: string | null;
  members: Player[];
}

/**
 * The name of each team of one competition (by id): its delegation ("ANTIOQUIA"; two
 * delegations "ANTIOQUIA / CALDAS"), numbered when a delegation has more than one there
 * ("ANTIOQUIA", "ANTIOQUIA 2"…, in order of their codes). No delegation: "Equipo" and its
 * code.
 */
export function teamNames(teams: NamedTeam[]): Map<string, string> {
  const base = (team: NamedTeam) => {
    const delegations = delegationsOfPlayers(team.members);
    if (delegations.length > 0) return delegations.map(({ name }) => name).join(' / ');
    return team.label === null ? 'Equipo' : `Equipo ${team.label}`;
  };
  const byBase = new Map<string, NamedTeam[]>();
  for (const team of teams) {
    const key = nameKey(base(team));
    byBase.set(key, [...(byBase.get(key) ?? []), team]);
  }
  const names = new Map<string, string>();
  for (const same of byBase.values()) {
    const ordered = same.toSorted(
      (a, b) =>
        (a.label ?? '￿').localeCompare(b.label ?? '￿', 'es', { numeric: true }) ||
        a.id.localeCompare(b.id),
    );
    ordered.forEach((team, index) => {
      names.set(team.id, index === 0 ? base(team) : `${base(team)} ${String(index + 1)}`);
    });
  }
  return names;
}

/* ---------- The encounter ---------- */

/**
 * Who plays one side of a match of the encounter: the player at a position (0 = A/X, 1 = B/Y,
 * 2 = C/Z), the side's doubles, or (Olímpico) the one of A/B (X/Y) the referee chose.
 */
type GameSide = { kind: 'position'; index: number } | { kind: 'doubles' } | { kind: 'chosen' };

const at = (index: number): GameSide => ({ kind: 'position', index });
const DOUBLES: GameSide = { kind: 'doubles' };
const CHOSEN: GameSide = { kind: 'chosen' };

/** The matches of each system, in order: who plays for the ABC team and for the XYZ team. */
const GAMES: Record<TeamSystem, [GameSide, GameSide][]> = {
  olimpico: [
    [at(0), at(0)],
    [at(1), at(1)],
    [DOUBLES, DOUBLES],
    [CHOSEN, at(2)],
    [at(2), CHOSEN],
  ],
  'olimpico-modificado': [
    [DOUBLES, DOUBLES],
    [at(0), at(0)],
    [at(1), at(1)],
    [at(0), at(1)],
    [at(1), at(0)],
  ],
  corbillon: [
    [at(0), at(0)],
    [at(1), at(1)],
    [DOUBLES, DOUBLES],
    [at(0), at(1)],
    [at(1), at(0)],
  ],
};

/** How each side of a match reads on the scoresheet ("A", "C / A o B", "X o Y", "Dobles"). */
function gameSideLabel(system: TeamSystem, side: 0 | 1, game: GameSide): string {
  const letters = POSITION_LETTERS[side];
  const [first, second, third] = letters;
  if (game.kind === 'position') return letters.at(game.index) ?? '';
  if (game.kind === 'chosen') return `${first} o ${second}`;
  return system === 'corbillon' ? 'Dobles' : `${third} / ${first} o ${second}`;
}

/** One match of an encounter: whether it is the doubles, and how each side reads. */
export interface EncounterGame {
  doubles: boolean;
  labels: [string, string];
}

/**
 * The letters a side of the match plays with (0 = A B C, 1 = X Y Z): the toss tells which
 * team is ABC (`abc`, a side of the match; the first one until it is told).
 */
export function lettersOf(side: 0 | 1, abc: 0 | 1 | null): 0 | 1 {
  return side === (abc ?? 0) ? 0 : 1;
}

/** Who a side of the match plays in a match of the system, by its letters. */
const gameSideOf = (game: [GameSide, GameSide], side: 0 | 1, abc: 0 | 1 | null) =>
  game[lettersOf(side, abc)];

/**
 * The matches of an encounter of the system, in order, as each side of the match reads them
 * (side 0 reads «X», «Z / X o Y»… when the toss made it the XYZ team).
 */
export function encounterGames(system: TeamSystem, abc: 0 | 1 | null = 0): EncounterGame[] {
  return GAMES[system].map((game) => ({
    doubles: game[0].kind === 'doubles',
    labels: [
      gameSideLabel(system, lettersOf(0, abc), gameSideOf(game, 0, abc)),
      gameSideLabel(system, lettersOf(1, abc), gameSideOf(game, 1, abc)),
    ],
  }));
}

/**
 * Who plays a side: the player ids, or null while the lineup (or the doubles, or the one the
 * referee chooses) isn't known.
 */
function sidePlayers(lineup: TeamLineup, side: 0 | 1, game: GameSide): string[] | null {
  const players = lineup.players[side];
  if (!players) return null;
  if (game.kind === 'position') {
    const id = players.at(game.index);
    return id === undefined ? null : [id];
  }
  if (game.kind === 'chosen') {
    const chosen = lineup.chosen[side];
    return chosen === null ? null : [chosen];
  }
  const doubles = lineup.doubles[side];
  return doubles ? [...doubles] : null;
}

/**
 * Who plays each match of the encounter (player ids of each side), as far as the lineup tells:
 * null for a side not known yet (its lineup, or its doubles, not given).
 */
export function encounterPlayers(
  system: TeamSystem,
  lineup: TeamLineup,
): [string[] | null, string[] | null][] {
  return GAMES[system].map((game) => [
    sidePlayers(lineup, 0, gameSideOf(game, 0, lineup.abc)),
    sidePlayers(lineup, 1, gameSideOf(game, 1, lineup.abc)),
  ]);
}

/**
 * Why a side's lineup isn't valid, or null when it is: as many players as positions (A, B, C;
 * A, B in Corbillon), all of the team, none twice.
 */
export function lineupProblem(
  system: TeamSystem,
  teamPlayers: string[],
  players: string[],
): string | null {
  const { positions } = teamSize(system);
  if (players.length !== positions) {
    return `la alineación son ${String(positions)} jugadores (${positions === 3 ? 'A, B, C' : 'A, B'})`;
  }
  if (players.some((id) => !teamPlayers.includes(id))) return 'un jugador no es del equipo';
  if (new Set(players).size !== players.length) return 'un jugador no puede ir en dos posiciones';
  return null;
}

/**
 * Why the player the referee chose for «A o B» (match 4) or «X o Y» (match 5) isn't valid, or
 * null when it is: only in the Copa olímpica, and one of the first two of the team's lineup
 * (whether or not they played the doubles: the referee decides). `letters`: the team's (0 =
 * ABC, 1 = XYZ).
 */
export function chosenProblem(
  system: TeamSystem,
  letters: 0 | 1,
  players: string[],
  playerId: string,
): string | null {
  const [first, second] = POSITION_LETTERS[letters];
  if (system !== 'olimpico')
    return `solo en la copa olímpica se elige quién juega ${first} o ${second}`;
  return players.slice(0, 2).includes(playerId)
    ? null
    : `el partido de «${first} o ${second}» lo juega ${first} o ${second} de la alineación`;
}

/**
 * Why a side's doubles aren't valid, or null when they are: two players of the team; in the
 * Olímpico systems, C with A or B (Z with X or Y).
 */
export function doublesProblem(
  system: TeamSystem,
  teamPlayers: string[],
  players: string[],
  doubles: string[],
): string | null {
  if (doubles.length !== 2 || doubles[0] === doubles[1]) {
    return 'los dobles son dos jugadores distintos';
  }
  if (doubles.some((id) => !teamPlayers.includes(id))) return 'un jugador no es del equipo';
  if (system === 'corbillon') return null;
  const [first, second] = players;
  const third = players.at(2);
  const withThird = third !== undefined && doubles.includes(third);
  const withFirstOrSecond = doubles.some((id) => id === first || id === second);
  return withThird && withFirstOrSecond
    ? null
    : 'en la copa olímpica los dobles son C con A o con B (Z con X o con Y)';
}

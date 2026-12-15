// A tournament as the services work on it. It is saved in relational tables (torneos,
// competencias, inscripciones, grupos, partidos…): db/tournamentMapper.ts turns one into the
// other. Group tables, positions and qualifiers are NOT stored: they are computed from the
// results.

import type { Group, GroupRules, Results } from '../domain/groupStage.ts';
import type { KnockoutDraw } from '../domain/knockout.ts';
import {
  categoriesOf,
  individualPlayers,
  TEAM_MODALITY,
  type Pair,
  type Participant,
  type Player,
  type Team,
} from '../domain/players.ts';
import { teamNames, teamSize, type TeamSystem } from '../domain/teams.ts';

/** Everything the organizer edits in Configuración (except the name). */
export interface TournamentSettings {
  /* General: shown on the tournament page. Sport, format, modalities and categories are
     names from catalogs that will live in their own tables (Deporte, Formato, Modalidad,
     Categoría). */
  sport: string;
  format: string;
  /** "Individual", "Dobles"… (at least one). */
  modalities: string[];
  /** "U11", "U13", "Mayores"… (at least one). */
  categories: string[];
  /**
   * Divisions by gender ("rama"): "Masculino" and/or "Femenino", or "Mixto" alone (men and
   * women play together). Each category × division is its own competition, in Individual and
   * in Dobles; Dobles mixtos is one per category (always "Mixto").
   */
  divisions: Division[];
  /** ISO date (YYYY-MM-DD). */
  startDate: string | null;
  endDate: string | null;
  location: string;
  /** Tables available to play on (1 to 100). */
  tables: number;

  /* Format */
  /** Group size suggested when drawing the groups. */
  defaultGroupSize: number;
  /** Players per group that advance to the knockout stage: 1 or 2. */
  qualifiersPerGroup: 1 | 2;
  /** When true, the top of the ranking heads the groups in the draw. */
  seeded: boolean;

  /* Rules */
  /** How group matches are played and scored. */
  groupRules: GroupRules;
  /** Best of N sets in the main bracket. */
  knockoutSetsPerMatch: number;
  /** The semifinal losers play for 3rd place; when false, both share 3rd place. */
  thirdPlaceMatch: boolean;
  /** How an encounter between two teams is played (Equipos). */
  teamSystem: TeamSystem;
}

/**
 * The draw of one competition (a category in a division): competitions never mix, so each
 * one has its own groups, results and bracket.
 */
export interface CategoryStage {
  /**
   * Drawn groups (they hold the same Player objects as `players`, or the same Team objects as
   * `teams` in Equipos), or null before the draw.
   */
  groups: Group<Participant>[] | null;
  /**
   * Match results keyed by "groupIndex-matchIndex" (in Equipos, each one is an encounter: its
   * lineup and its matches).
   */
  results: Results;
  /** Main bracket draw, or null before it is drawn. */
  knockout: KnockoutDraw | null;
  /**
   * Knockout match results keyed by "round-index" (round 0 = first round). The match for
   * 3rd place is match 1 of the final's round.
   */
  knockoutResults: Results;
  /**
   * When and where each match is played, set by hand by the organizer: group matches keyed by
   * "g:groupIndex-matchIndex", knockout ones by "k:round-index". Missing = not scheduled.
   */
  schedule: Partial<Record<string, MatchSchedule>>;
  /**
   * Cards and time-outs of each match (same keys as `schedule`; in an encounter, of each of
   * its matches: see gameCardKey): one list per side, in order. Missing = none.
   */
  cards: Partial<Record<string, MatchCards>>;
}

/** Key of the cards of one match of an encounter ("g:0-1/2": its 3rd match). */
export function gameCardKey(matchKey: string, game: number): string {
  return `${matchKey}/${String(game)}`;
}

/**
 * What the umpire shows a player in a match: A = yellow (warning), AR1 = yellow/red (1 point
 * to the opponent), AR2 = yellow/red (2 points), TO = time-out (one per player and match).
 */
export const MATCH_CARDS = ['A', 'AR1', 'AR2', 'TO'] as const;
export type MatchCard = (typeof MATCH_CARDS)[number];

/** A card given, with why (the umpire's reason; none for a time-out). */
export interface GivenCard {
  card: MatchCard;
  reason: string | null;
}

/** The cards of each side of a match (side 0 and side 1), in order. */
export type MatchCards = [GivenCard[], GivenCard[]];

/** Day, time and table of a match; each one can be left empty. */
export interface MatchSchedule {
  /** ISO date (YYYY-MM-DD). */
  date: string | null;
  /** 24-hour time (HH:MM). */
  time: string | null;
  /** Table number, from 1 to the tournament's tables. */
  table: number | null;
}

export interface Tournament {
  id: string;
  name: string;
  /** The organizer who created it: only they can change it (anyone can see it). */
  ownerId: string;
  settings: TournamentSettings;
  /** Registered players of every category (kept sorted by ranking). */
  players: Player[];
  /** Pairs of doubles and mixed doubles (their players are in `players`). */
  pairs: Pair[];
  /** Teams (their players are in `players`; their names are kept by nameTeams). */
  teams: Team[];
  /** Draw of each competition, by its key ("U19 · Femenino"; created when first used). */
  stages: Partial<Record<string, CategoryStage>>;
  /**
   * The event's program (Programación): one grid per day of time rows × tables, shared by
   * every competition (a row can have several categories). Each category places its own
   * groups and rounds in it.
   */
  program: Program;
  /** Short code of each competition on the program ("IM", "WS"), by its key; missing = default. */
  eventCodes: Partial<Record<string, string>>;
}

/**
 * What goes in a cell of the program: a whole group (its matches are played there, in that
 * time row), one match of a group ("1-3 of group 3", which wins over its group's cell), or a
 * match of a knockout round ("R64", "QF", "FINAL"): the round's matches fill that round's
 * cells in order (by day, time and table).
 */
export type ProgramItem =
  | { kind: 'group'; competition: string; groupIndex: number }
  | { kind: 'match'; competition: string; groupIndex: number; matchIndex: number }
  | {
      kind: 'round';
      competition: string;
      /** Players in the round: 128, 64… 4 (semifinals), 2 (final). */
      players: number;
      /** The match for 3rd place (players = 2). */
      thirdPlace?: boolean;
    };

/** A row of a day: a time range with one cell per table, or a pause across ("ALMUERZO"). */
export interface ProgramRow {
  id: string;
  /** HH:MM. */
  start: string;
  /** HH:MM, or null (open end). */
  end: string | null;
  /** Text of a pause row (across every table); null for a playing row. */
  pause: string | null;
  /** What each table plays in this row, by table number ("1", "2"…). */
  cells: Partial<Record<string, ProgramItem>>;
}

export interface ProgramDay {
  id: string;
  /** ISO date (YYYY-MM-DD). */
  date: string;
  rows: ProgramRow[];
}

export interface Program {
  days: ProgramDay[];
  /**
   * How long a row lasts, in minutes: a row with a whole group takes `group`; a row with an
   * encounter of Equipos (a group's or a round's), `encounter` (the longer of the two if it
   * has both); any other row (single matches) takes `match`. Each row starts where the
   * previous one ends (the frontend works the times out).
   */
  minutes: { match: number; group: number; encounter: number };
}

/** Default lengths: a match 20 minutes, a whole group on a table 1 hour, an encounter 2 hours. */
export const DEFAULT_PROGRAM_MINUTES = { match: 20, group: 60, encounter: 120 };

/**
 * One competition of a tournament (a category in a division): its players and its stage.
 * The rules (domain/) and the view work on this; changes are written back with
 * `commitScope`.
 */
export interface CategoryScope extends CategoryStage {
  id: string;
  name: string;
  settings: TournamentSettings;
  /** The competition's key ("U19 · Femenino"). */
  category: string;
  /** Its modality (Individual if the competition no longer exists). */
  modality: PlayedModality;
  /** Players of this competition only (Individual; none in doubles). */
  players: Player[];
  /** Pairs of this competition only (Dobles, Dobles mixtos; none in Individual). */
  pairs: Pair[];
  /** Teams of this competition only (Equipos). */
  teams: Team[];
}

/**
 * Who the groups of a competition are drawn with: its teams in Equipos, its players (who play
 * individual) otherwise.
 */
export function groupEntrants(scope: Pick<CategoryScope, 'modality' | 'players' | 'teams'>) {
  return scope.modality === TEAM_MODALITY ? scope.teams : individualPlayers(scope.players);
}

export function emptyStage(): CategoryStage {
  return {
    groups: null,
    results: {},
    knockout: null,
    knockoutResults: {},
    schedule: {},
    cards: {},
  };
}

export const DIVISIONS = ['Masculino', 'Femenino', 'Mixto'] as const;
export type Division = (typeof DIVISIONS)[number];

export const INDIVIDUAL = 'Individual';

/**
 * «Grupos sucesivos»: Individual plays rounds of groups until a final group, with no bracket
 * (see domain/groupRounds.ts); the other modalities play groups and bracket as always.
 */
export const GROUP_ROUNDS_FORMAT = 'Grupos sucesivos';

/** The competition plays successive rounds of groups (Individual in «Grupos sucesivos»). */
export function playsGroupRounds(scope: {
  settings: Pick<TournamentSettings, 'format'>;
  modality: PlayedModality;
}): boolean {
  return scope.settings.format === GROUP_ROUNDS_FORMAT && scope.modality === INDIVIDUAL;
}

/**
 * «Todos contra todos»: Individual plays a single group with every player (3 to 20), whose
 * table is the final ranking; the other modalities play groups and bracket.
 */
export const ROUND_ROBIN_FORMAT = 'Todos contra todos';

/** Most players in «Todos contra todos» (20 make 190 matches). */
export const ROUND_ROBIN_MAX_PLAYERS = 20;

/** The competition is one group with everyone (Individual in «Todos contra todos»). */
export function playsRoundRobin(scope: {
  settings: Pick<TournamentSettings, 'format'>;
  modality: PlayedModality;
}): boolean {
  return scope.settings.format === ROUND_ROBIN_FORMAT && scope.modality === INDIVIDUAL;
}

/**
 * Modalities with their competitions: Individual and Equipos (groups, then the bracket) and
 * the pairs' ones (straight to the bracket).
 */
export const PLAYED_MODALITIES = [INDIVIDUAL, 'Dobles', 'Dobles mixtos', TEAM_MODALITY] as const;
export type PlayedModality = (typeof PLAYED_MODALITIES)[number];

/**
 * One competition of the tournament: a category in a division of a modality ("U19 ·
 * Femenino", "Dobles · U15 · Masculino", "Mixtos · U13", "Equipos · U15 ·
 * Femenino").
 */
export interface Competition {
  /** How it is named in the routes and the view. */
  key: string;
  modality: PlayedModality;
  category: string;
  division: Division;
}

/**
 * A competition's key. Individual keeps the plain "category · division" (links, programs and
 * draws saved before the modalities keep working).
 */
export function competitionKey(
  modality: PlayedModality,
  category: string,
  division: Division,
): string {
  if (modality === 'Dobles mixtos') return `Mixtos · ${category}`;
  if (modality === 'Dobles') return `Dobles · ${category} · ${division}`;
  if (modality === TEAM_MODALITY) return `Equipos · ${category} · ${division}`;
  return `${category} · ${division}`;
}

const isPlayedModality = (name: string): name is PlayedModality =>
  (PLAYED_MODALITIES as readonly string[]).includes(name);

/**
 * Divisions of the teams: men's and women's apart, never mixed. The tournament's own
 * (Masculino and/or Femenino); with only "Mixto", both.
 */
export function teamDivisions(divisions: Division[]): Division[] {
  const apart = divisions.filter((division) => division !== 'Mixto');
  return apart.length > 0 ? apart : ['Masculino', 'Femenino'];
}

/**
 * «Libre» (libre integrado): the adults' category where men and women play together, whatever
 * the tournament's divisions (Mayores keeps them apart). Individual only; it counts as old as
 * Mayores, so anyone who may play Mayores (any younger player, playing up) may play it.
 */
export const FREE_CATEGORY = 'Libre';

/** The category played only in Individual, always mixed. */
export const isFreeCategory = (category: string | null | undefined): boolean =>
  category === FREE_CATEGORY;

/** The divisions of a modality's competitions in a category (none: not played in it). */
function divisionsOfModality(
  modality: PlayedModality,
  category: string,
  divisions: Division[],
): Division[] {
  if (isFreeCategory(category)) return modality === INDIVIDUAL ? ['Mixto'] : [];
  if (modality === 'Dobles mixtos') return ['Mixto'];
  if (modality === TEAM_MODALITY) return teamDivisions(divisions);
  return divisions;
}

/**
 * Every competition, modality by modality in the settings' order: each category in each
 * division (Dobles mixtos: each category, "Mixto"; Equipos: Masculino and Femenino apart;
 * Libre: only Individual, "Mixto").
 */
export function competitionsOf(settings: TournamentSettings): Competition[] {
  return settings.modalities.filter(isPlayedModality).flatMap((modality) =>
    settings.categories.flatMap((category) =>
      divisionsOfModality(modality, category, settings.divisions).map((division) => ({
        key: competitionKey(modality, category, division),
        modality,
        category,
        division,
      })),
    ),
  );
}

/** A competition without groups: its participants go straight to the bracket (the pairs'). */
export function isDirectKnockout(competition: Pick<Competition, 'modality'>): boolean {
  return competition.modality === 'Dobles' || competition.modality === 'Dobles mixtos';
}

/** Equipos: with this many teams at most there are no groups, the final is played directly. */
export const DIRECT_TEAMS = 2;

/**
 * A competition played straight in the bracket, without groups: the pairs' always; Equipos
 * with 1 or 2 teams and no groups drawn (the final directly; a lone team is the champion), or
 * whose bracket was drawn that way (a team added later waits outside it).
 */
export function playsDirect(
  scope: Pick<CategoryScope, 'modality' | 'teams' | 'groups' | 'knockout'>,
): boolean {
  if (isDirectKnockout(scope)) return true;
  if (scope.modality !== TEAM_MODALITY || scope.groups !== null) return false;
  return (
    scope.teams.length <= DIRECT_TEAMS ||
    (scope.knockout?.slots.some((slot) => slot.kind === 'entry') ?? false)
  );
}

/** Who goes straight into a bracket without groups: the teams in Equipos, else the pairs. */
export function directEntrants(
  scope: Pick<CategoryScope, 'modality' | 'pairs' | 'teams'>,
): Participant[] {
  return scope.modality === TEAM_MODALITY ? scope.teams : scope.pairs;
}

/** A competition of teams: each match is an encounter. */
export function isTeamCompetition(competition: Pick<Competition, 'modality'>): boolean {
  return competition.modality === TEAM_MODALITY;
}

/**
 * A player plays in an Individual competition: they play individual (not only doubles), one of
 * their categories (own or signed up for), and the same gender unless it is mixed.
 */
export function playsIn(player: Player, competition: Competition): boolean {
  if (competition.modality !== INDIVIDUAL || !player.modalities.individual) return false;
  if (!categoriesOf(player).includes(competition.category)) return false;
  if (competition.division === 'Mixto') return true;
  return player.gender === (competition.division === 'Femenino' ? 'F' : 'M');
}

/**
 * A pair plays in a competition of its modality and category: in Dobles, the division of
 * both players' gender (any in "Mixto"); Dobles mixtos has a single one.
 */
export function pairPlaysIn(pair: Pair, competition: Competition): boolean {
  if (pair.modality !== competition.modality || pair.category !== competition.category) {
    return false;
  }
  if (competition.division === 'Mixto') return true;
  const gender = competition.division === 'Femenino' ? 'F' : 'M';
  return pair.members.every((member) => member.gender === gender);
}

/** A team plays in the Equipos competition of its category and its players' gender. */
export function teamPlaysIn(team: Team, competition: Competition): boolean {
  if (competition.modality !== TEAM_MODALITY || team.category !== competition.category) {
    return false;
  }
  const gender = competition.division === 'Femenino' ? 'F' : 'M';
  return team.members.every((member) => member.gender === gender);
}

/** The competition a team plays in, or undefined if none fits. */
export function competitionOfTeam(
  settings: TournamentSettings,
  team: Team,
): Competition | undefined {
  return competitionsOf(settings).find((competition) => teamPlaysIn(team, competition));
}

/**
 * Gives every team its name: its delegation's, numbered when the delegation has more than one
 * in the same competition (see teamNames). Run after teams change and when read.
 */
export function nameTeams(tournament: Pick<Tournament, 'settings' | 'teams'>): void {
  const byCompetition = new Map<string, Team[]>();
  for (const team of tournament.teams) {
    const key = competitionOfTeam(tournament.settings, team)?.key ?? `?${team.category}`;
    byCompetition.set(key, [...(byCompetition.get(key) ?? []), team]);
  }
  for (const teams of byCompetition.values()) {
    const names = teamNames(teams);
    for (const team of teams) team.name = names.get(team.id) ?? team.name;
  }
}

/** Players of a team whose rankings make the team's, in the tournament's system. */
export function teamRankedOf(settings: Pick<TournamentSettings, 'teamSystem'>): number {
  return teamSize(settings.teamSystem).positions;
}

/** The competition a pair plays in, or undefined if none fits (its division isn't played). */
export function competitionOfPair(
  settings: TournamentSettings,
  pair: Pair,
): Competition | undefined {
  return competitionsOf(settings).find((competition) => pairPlaysIn(pair, competition));
}

/** The competition a player plays in, or undefined if none fits (e.g. no gender given). */
export function competitionOfPlayer(
  settings: TournamentSettings,
  player: Player,
): Competition | undefined {
  return competitionsOf(settings).find((competition) => playsIn(player, competition));
}

/** Every competition a player plays in (one per category signed up for). */
export function competitionsOfPlayer(settings: TournamentSettings, player: Player): Competition[] {
  return competitionsOf(settings).filter((competition) => playsIn(player, competition));
}

/** A competition's players and draw (an empty one if nothing was drawn yet). */
export function scopeOf(tournament: Tournament, key: string): CategoryScope {
  const stage = tournament.stages[key] ?? emptyStage();
  const competition = competitionsOf(tournament.settings).find((entry) => entry.key === key);
  return {
    id: tournament.id,
    name: tournament.name,
    settings: tournament.settings,
    category: key,
    modality: competition?.modality ?? INDIVIDUAL,
    players: competition ? tournament.players.filter((player) => playsIn(player, competition)) : [],
    pairs: competition ? tournament.pairs.filter((pair) => pairPlaysIn(pair, competition)) : [],
    teams: competition ? tournament.teams.filter((team) => teamPlaysIn(team, competition)) : [],
    groups: stage.groups,
    results: stage.results,
    knockout: stage.knockout,
    knockoutResults: stage.knockoutResults,
    schedule: stage.schedule,
    cards: stage.cards,
  };
}

/** Writes a category's competition back into the tournament. */
export function commitScope(tournament: Tournament, scope: CategoryScope): void {
  tournament.stages[scope.category] = {
    groups: scope.groups,
    results: scope.results,
    knockout: scope.knockout,
    knockoutResults: scope.knockoutResults,
    schedule: scope.schedule,
    cards: scope.cards,
  };
}

/** Key of a match's schedule: "g:groupIndex-matchIndex" or "k:round-index". */
export function scheduleKey(phase: 'groups' | 'knockout', group: number, index: number): string {
  return `${phase === 'groups' ? 'g' : 'k'}:${String(group)}-${String(index)}`;
}

/** Every competition (each category in each division). */
export function allScopes(tournament: Tournament): CategoryScope[] {
  return competitionsOf(tournament.settings).map((competition) =>
    scopeOf(tournament, competition.key),
  );
}

/**
 * The format decides how Individual is played (groups and bracket, or successive group
 * rounds): it can't change once an Individual competition has a draw.
 */
export function formatLocked(tournament: Tournament): boolean {
  return allScopes(tournament).some(
    (scope) => scope.modality === INDIVIDUAL && (scope.groups !== null || scope.knockout !== null),
  );
}

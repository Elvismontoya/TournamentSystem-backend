// What the API returns for a tournament: the stored data plus everything computed from it
// (match summaries, group tables, tie-breaks, qualifiers, seeds…), so the frontend only
// has to show it. These shapes are the API contract (copied in the frontend's api/types.ts).

import {
  anyResults,
  computeGroupTable,
  countFinished,
  emptySets,
  getQualifiers,
  groupCountFor,
  groupHasResults,
  groupSizes,
  locatePlayer,
  matchCount,
  matchKey,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  pairingsFor,
  setNotation,
  setsToWin,
  setWinner,
  summarizeMatch,
  ENCOUNTER_GAMES_TO_WIN,
  type GameResult,
  type GroupRules,
  type GroupTable,
  type MatchResult,
  type TeamLineup,
  type MatchSummary,
  type Pairing,
  type Scoring,
} from '../domain/groupStage.ts';
import {
  bracketSize,
  nextMatchOf,
  playKnockout,
  roundName,
  seedCountFor,
  type Entrant,
  type KnockoutDraw,
  type KnockoutMatch,
  type PlayedKnockout,
  type SlotPlayer,
} from '../domain/knockout.ts';
import {
  nextFreeBib,
  sortByRanking,
  TEAM_MODALITY,
  TEAM_RANKED_PLAYERS,
  type Pair,
  type Participant,
  type Player,
  type Team,
} from '../domain/players.ts';
import { encounterGames, encounterPlayers, type TeamSystem } from '../domain/teams.ts';
import {
  groupRoundName,
  groupRoundsRanking,
  isFinalRound,
  nextRoundGroupCount,
  ROUND_QUALIFIERS,
  roundOf,
  roundQualifiers,
  splitRounds,
  storedRoundAt,
} from '../domain/groupRounds.ts';
import { finalRanking, knockoutFinished, type RankingEntry } from '../domain/ranking.ts';
import {
  allScopes,
  competitionsOf,
  gameCardKey,
  directEntrants,
  formatLocked,
  groupEntrants,
  playsDirect,
  playsGroupRounds,
  playsRoundRobin,
  scheduleKey,
  scopeOf,
  teamRankedOf,
  type CategoryScope,
  type Competition,
  type Division,
  type MatchCards,
  type MatchSchedule,
  type PlayedModality,
  type Program,
  type Tournament,
} from '../models/tournament.ts';
import {
  groupKey,
  groupMatchKey,
  programPlan,
  roundKey,
  type ProgramPlan,
  type ProgramSlot,
} from '../domain/program.ts';

/** Tournament settings plus limits, flattened for the frontend (Configuración and the rest). */
export interface SettingsView {
  sport: string;
  format: string;
  modalities: string[];
  categories: string[];
  /** Masculino/Femenino, or Mixto alone. */
  divisions: Division[];
  startDate: string | null;
  endDate: string | null;
  location: string;
  /** Tables available to play on. */
  tables: number;
  minGroupSize: number;
  maxGroupSize: number;
  defaultGroupSize: number;
  /** 1 or 2. */
  qualifiersPerGroup: number;
  seeded: boolean;
  /** Results entered with the points of each set ("points") or the final score ("sets"). */
  scoring: Scoring;
  /** Group matches: best of N sets. */
  setsPerMatch: number;
  setsToWin: number;
  gamePoints: number;
  winMargin: number;
  knockoutSetsPerMatch: number;
  /** The semifinal losers play for 3rd place; when false, both share 3rd place. */
  thirdPlaceMatch: boolean;
  pointsWin: number;
  pointsLoss: number;
  pointsWalkover: number;
  /** Results were entered: match rules (sets, points per set, margin) can't change. */
  rulesLocked: boolean;
  /** Knockout results were entered: knockoutSetsPerMatch can't change. */
  knockoutRulesLocked: boolean;
  /** The match for 3rd place has results: it can't be turned off. */
  thirdPlaceLocked: boolean;
  /** How an encounter between two teams is played (Equipos). */
  teamSystem: TeamSystem;
  /** The team competitions have groups drawn: the system can't change. */
  teamSystemLocked: boolean;
  /** An Individual competition has a draw: the format can't change. */
  formatLocked: boolean;
}

/** One match of an encounter between two teams. */
export interface EncounterGameView {
  /** Its place in the encounter (0 = first match). */
  index: number;
  doubles: boolean;
  /** How each side reads on the scoresheet ("A", "C / A o B", "X o Y"). */
  labels: [string, string];
  /** Who plays each side (player ids), as far as the lineup tells; null = not known yet. */
  players: [string[] | null, string[] | null];
  /** What was entered (empty sets if nothing yet). */
  result: GameResult;
  summary: MatchSummary;
  setWinners: (0 | 1 | null)[];
  notation: [string, string];
  /** The encounter was decided before it: it isn't played. */
  skipped: boolean;
  /** Cards and time-out of each side. */
  cards: MatchCards;
}

/** An encounter between two teams: its lineup and its matches. */
export interface EncounterView {
  system: TeamSystem;
  lineup: TeamLineup;
  games: EncounterGameView[];
}

export interface KnockoutMatchView {
  round: number;
  index: number;
  /** "Cuartos de final", "Final"… */
  roundName: string;
  entrants: [Entrant, Entrant];
  /** What was entered (empty sets if nothing yet). */
  result: MatchResult;
  summary: MatchSummary;
  setWinners: (0 | 1 | null)[];
  notation: [string, string];
  /** Both players known: results can be entered. */
  playable: boolean;
  /** Who goes on: the winner, the side facing a bye, or pending. */
  advances: Entrant;
  /** The winner already has results in the next match: this one can't change. */
  locked: boolean;
  /** Day, time and table: its own, or else the program's (null if neither). */
  schedule: ScheduleView | null;
  /** The schedule set on this match by hand (it wins over the program's). */
  ownSchedule: MatchSchedule | null;
  /** Cards and time-out of each side (A, AR1, AR2, TO). */
  cards: MatchCards;
  /** Equipos: the encounter (null in the other modalities). */
  encounter: EncounterView | null;
}

export interface KnockoutView extends KnockoutDraw {
  /** Every round's matches; the last round holds the final. */
  rounds: KnockoutMatchView[][];
  /** Match for 3rd place (round = final's round, index 1), or null if it isn't played. */
  thirdPlace: KnockoutMatchView | null;
  /** A player, or a pair in doubles. */
  champion: Participant | null;
  /** Final decided and, if it is played, the match for 3rd place too. */
  finished: boolean;
  /** Any knockout result entered: the draw and the group stage can't change. */
  hasResults: boolean;
  /** Matches with two players, and how many of them are finished. */
  playable: number;
  played: number;
  /**
   * Matches of the group stage: match IDs are unique in the competition, group matches
   * first (1…groupMatches), so the bracket's go on from groupMatches + 1.
   */
  groupMatches: number;
}

export interface MatchView {
  /** Match number inside the group (order of play). */
  index: number;
  /** Positions inside the group (0-based) of the two players. */
  players: Pairing;
  /** What was entered (empty sets if nothing yet). */
  result: MatchResult;
  summary: MatchSummary;
  /** Winner of each entered set (null = not entered or not a valid set). */
  setWinners: (0 | 1 | null)[];
  /** Scoresheet shorthand from each player's side ("5, -9, 6" or "W.O."). */
  notation: [string, string];
  /** Day, time and table: its own, or else the group's in the program (null if neither). */
  schedule: ScheduleView | null;
  /** The schedule set on this match by hand (it wins over the program's). */
  ownSchedule: MatchSchedule | null;
  /** Cards and time-out of each side (A, AR1, AR2, TO). */
  cards: MatchCards;
  /** Equipos: the encounter (null in the other modalities). */
  encounter: EncounterView | null;
}

export interface GroupView {
  name: string;
  /** Its round (1 except in «Grupos sucesivos», where later rounds follow the 1st). */
  round: number;
  /** Its players (Individual) or teams (Equipos). */
  players: Participant[];
  matches: MatchView[];
  table: GroupTable<Participant>;
  finished: number;
  total: number;
  complete: boolean;
  hasResults: boolean;
  /** 1st, 2nd… of the group once decided (null while pending). */
  qualifiers: (Participant | null)[];
  /** Finished, but an unresolved tie straddles the qualification cut (needs a draw). */
  qualificationPending: boolean;
}

export interface GroupStageView {
  groups: GroupView[];
  /** Registered players (or teams) not in any group (added after the draw or taken out by hand). */
  withoutGroup: Participant[];
  played: number;
  total: number;
  hasResults: boolean;
  /** Size the main bracket will have (power of 2; 0 in «Grupos sucesivos»: no bracket). */
  knockoutSize: number;
}

/** One round of groups of «Grupos sucesivos». */
export interface GroupRoundView {
  /** 1, 2… */
  number: number;
  /** "1.ª ronda". */
  name: string;
  /** Index of its first group in groupStage.groups (its groups go one after another). */
  first: number;
  /** How many groups it has. */
  count: number;
  /** A single group: the final group. */
  final: boolean;
}

/** Successive group rounds (Individual in «Grupos sucesivos»). */
export interface GroupRoundsView {
  rounds: GroupRoundView[];
  /**
   * The round that can be drawn now (every group of the last one has its 1st and 2nd
   * decided): its players and groups. Null while it can't, and once the final group is drawn.
   */
  next: {
    number: number;
    name: string;
    players: number;
    groupCount: number;
    final: boolean;
  } | null;
  /** The last round can be deleted: it isn't the 1st and has no results. */
  canDeleteLast: boolean;
}

/**
 * One competition (a category in a division of a modality): its draw, matches, bracket and
 * ranking.
 */
export interface CategoryView {
  /** "U19 · Femenino", "Dobles · U15 · Masculino": the competition's key (in the routes). */
  name: string;
  /** "Individual", "Dobles" or "Dobles mixtos". */
  modality: PlayedModality;
  category: string;
  division: Division;
  /** Players of this competition (pairs, in doubles; teams, in Equipos). */
  registered: number;
  /** Pairs of this competition (none in Individual). */
  pairs: Pair[];
  /** Teams of this competition (Equipos only). */
  teams: Team[];
  /**
   * Straight to the bracket, without groups: doubles always; Equipos with 1 or 2 teams (the
   * final directly) or whose bracket was drawn that way.
   */
  direct: boolean;
  /**
   * Pairs (or teams) formed after the bracket without groups was drawn: they aren't in it
   * (until it is drawn again, or one is put on a bye by hand). Empty before the draw and with
   * groups.
   */
  withoutBracket: Participant[];
  /**
   * Seeds, in seed order: top of the ranking, one per group (Individual); in doubles, the
   * best pairs by the sum of their rankings (a quarter of the bracket, at least 2).
   */
  seedIds: string[];
  groupStage: GroupStageView | null;
  /** «Grupos sucesivos» (Individual): its rounds of groups; null in any other competition. */
  groupRounds: GroupRoundsView | null;
  knockout: KnockoutView | null;
  /** Final ranking (every player who played), once the competition is over; null before. */
  ranking: RankingEntry[] | null;
  /** A single group: no knockout, its table is the final result. */
  singleGroup: boolean;
  /** Winner of the competition (knockout final, or 1st of a single group): a player or a pair. */
  champion: Participant | null;
  /** Over: knockout decided (with 3rd place if played), or single group fully played. */
  finished: boolean;
}

export interface TournamentView {
  id: string;
  name: string;
  /** Account that created it: the frontend shows the editing tools only to its owner. */
  ownerId: string;
  settings: SettingsView;
  /** Registered players of every category, highest ranking first. */
  players: Player[];
  /** Pairs of doubles and mixed doubles of every category. */
  pairs: Pair[];
  /** Teams of every category. */
  teams: Team[];
  /** Nr. a new player gets if none is given (Nr. are unique in the whole tournament). */
  nextBib: number;
  /** One competition per category and division ("U19 · Femenino"): they never mix. */
  categories: CategoryView[];
  /** The event's program, shared by every competition (days × time rows × tables). */
  program: Program;
  /** Short codes set by the organizer per competition (the rest use a default). */
  eventCodes: Partial<Record<string, string>>;
}

/** A match's day, time and table as shown: its own, or the one the program gives it. */
export interface ScheduleView extends MatchSchedule {
  /** End of the program's time row (when it comes from the program). */
  end: string | null;
  /** From the program (the group's block or the round's cell), not set on the match. */
  fromProgram: boolean;
}

export interface DrawPreview {
  groupSize: number;
  groupCount: number;
  sizes: number[];
  /** Players (or teams) who will head each group, in group order. */
  seeds: Participant[];
  /** Match order for each group size present. */
  orders: { size: number; pairs: Pairing[] }[];
}

function settingsOf(tournament: Tournament): SettingsView {
  const { groupRules: rules, ...settings } = tournament.settings;
  const scopes = allScopes(tournament);
  return {
    sport: settings.sport,
    format: settings.format,
    modalities: settings.modalities,
    categories: settings.categories,
    divisions: settings.divisions,
    startDate: settings.startDate,
    endDate: settings.endDate,
    location: settings.location,
    tables: settings.tables,
    minGroupSize: MIN_GROUP_SIZE,
    maxGroupSize: MAX_GROUP_SIZE,
    defaultGroupSize: settings.defaultGroupSize,
    qualifiersPerGroup: settings.qualifiersPerGroup,
    seeded: settings.seeded,
    scoring: rules.scoring,
    setsPerMatch: rules.setsPerMatch,
    setsToWin: setsToWin(rules),
    gamePoints: rules.gamePoints,
    winMargin: rules.winMargin,
    knockoutSetsPerMatch: settings.knockoutSetsPerMatch,
    thirdPlaceMatch: settings.thirdPlaceMatch,
    pointsWin: rules.points.win,
    pointsLoss: rules.points.loss,
    pointsWalkover: rules.points.walkover,
    // Rules are shared by every category: any category's results lock them.
    rulesLocked: scopes.some(
      (scope) => anyResults(scope.results) || anyResults(scope.knockoutResults),
    ),
    knockoutRulesLocked: scopes.some((scope) => anyResults(scope.knockoutResults)),
    thirdPlaceLocked: scopes.some(
      (scope) => knockoutRoundsOf(scope)?.thirdPlace?.summary.started ?? false,
    ),
    teamSystem: settings.teamSystem,
    teamSystemLocked: scopes.some(
      (scope) => scope.modality === TEAM_MODALITY && scope.groups !== null,
    ),
    formatLocked: formatLocked(tournament),
  };
}

/**
 * An encounter between two teams as shown: the lineup (nulls while not handed in) and each of
 * its matches, with who plays it, what was entered and its cards. `key`: the encounter's
 * schedule key (its matches' cards hang from it). Null when the result isn't an encounter.
 */
function encounterView(
  scope: CategoryScope,
  result: MatchResult | undefined,
  rules: GroupRules,
  key: string,
): EncounterView | null {
  if (scope.modality !== TEAM_MODALITY) return null;
  const system = scope.settings.teamSystem;
  const lineup: TeamLineup = result?.lineup ?? {
    abc: null,
    players: [null, null],
    doubles: [null, null],
    chosen: [null, null],
  };
  const players = encounterPlayers(system, lineup);
  const decided = summarizeMatch(result ?? { sets: [], games: [] }, rules);
  let won: [number, number] = [0, 0];
  return {
    system,
    lineup,
    games: encounterGames(system, lineup.abc).map((game, index): EncounterGameView => {
      const entered = result?.games?.[index] ?? undefined;
      const summary = summarizeMatch(entered, rules);
      // Matches after a team reached 3 wins aren't played.
      const skipped =
        decided.walkover || won[0] === ENCOUNTER_GAMES_TO_WIN || won[1] === ENCOUNTER_GAMES_TO_WIN;
      if (!skipped && summary.winner !== null) {
        won = summary.winner === 0 ? [won[0] + 1, won[1]] : [won[0], won[1] + 1];
      }
      const shown = entered ?? { sets: emptySets(rules) };
      return {
        index,
        doubles: game.doubles,
        labels: game.labels,
        players: players[index] ?? [null, null],
        result: shown,
        summary,
        setWinners: shown.sets.map((set) => setWinner(set, rules)),
        notation: [setNotation(entered, 0, rules), setNotation(entered, 1, rules)],
        skipped,
        cards: scope.cards[gameCardKey(key, index)] ?? [[], []],
      };
    }),
  };
}

/** Knockout matches use the group rules except for their own number of sets. */
export function knockoutRulesOf(tournament: CategoryScope): GroupRules {
  const { groupRules, knockoutSetsPerMatch } = tournament.settings;
  return { ...groupRules, setsPerMatch: knockoutSetsPerMatch };
}

/** Who holds each qualifier slot (1.º/2.º of a group) right now; null while undecided. */
export function slotPlayerOf(tournament: CategoryScope): SlotPlayer {
  const { groups, results, settings } = tournament;
  const { qualifiersPerGroup, groupRules } = settings;
  const qualifiers = (groups ?? []).map((group, groupIndex) =>
    getQualifiers(group, groupIndex, results, qualifiersPerGroup, groupRules),
  );
  return (slot) => qualifiers[slot.groupIndex]?.[slot.place - 1]?.player ?? null;
}

/**
 * The bracket played out with the current group qualifiers (or, without groups, the pairs
 * placed in it); null before it is drawn.
 */
export function knockoutRoundsOf(tournament: CategoryScope): PlayedKnockout | null {
  const { knockout, groups, knockoutResults, settings, pairs, teams } = tournament;
  if (!knockout) return null;
  if (!groups && knockout.slots.some((slot) => slot.kind === 'qualifier')) return null;
  return playKnockout(
    knockout,
    slotPlayerOf(tournament),
    knockoutResults,
    knockoutRulesOf(tournament),
    settings.thirdPlaceMatch,
    // Without groups: a pair, or (the final of 1-2 teams) a team.
    (id) => pairs.find((pair) => pair.id === id) ?? teams.find((team) => team.id === id) ?? null,
  );
}

/** A knockout match by position; the match for 3rd place is match 1 of the final's round. */
export function knockoutMatchAt(
  played: PlayedKnockout,
  round: number,
  index: number,
): KnockoutMatch | undefined {
  if (round === played.rounds.length - 1 && index === 1) return played.thirdPlace ?? undefined;
  return played.rounds.at(round)?.at(index);
}

/**
 * A match can't change once a match it feeds has results: the next match (its winner) and,
 * for a semifinal, the match for 3rd place (its loser).
 */
export function knockoutMatchLocked(played: PlayedKnockout, round: number, index: number): boolean {
  const next = nextMatchOf(2 ** played.rounds.length, round, index);
  const fed = [
    next ? knockoutMatchAt(played, next.round, next.index) : undefined,
    round === played.rounds.length - 2 ? played.thirdPlace : null,
  ];
  return fed.some((match) => match?.summary.started ?? false);
}

/**
 * A match's schedule: its own (set by hand on the match) or, if it has none, the program's.
 */
function scheduleOf(
  own: MatchSchedule | undefined,
  fromProgram: ProgramSlot | undefined,
): Pick<KnockoutMatchView, 'schedule' | 'ownSchedule'> {
  if (own) return { schedule: { ...own, end: null, fromProgram: false }, ownSchedule: own };
  if (fromProgram) {
    const { date, time, end, table } = fromProgram;
    return { schedule: { date, time, end, table, fromProgram: true }, ownSchedule: null };
  }
  return { schedule: null, ownSchedule: null };
}

function knockoutOf(tournament: CategoryScope, plan: ProgramPlan): KnockoutView | null {
  const { knockout } = tournament;
  const played = knockoutRoundsOf(tournament);
  if (!knockout || !played) return null;
  const rules = knockoutRulesOf(tournament);
  const roundCount = played.rounds.length;

  // A round's matches fill its cells in the program in order (byes aren't matches).
  const programSlot = (match: KnockoutMatch): ProgramSlot | undefined => {
    const thirdPlace = match.round === roundCount - 1 && match.index === 1;
    const players = 2 ** (roundCount - match.round);
    const slots = plan.rounds.get(roundKey(tournament.category, players, thirdPlace));
    if (!slots || match.entrants.some((entrant) => entrant.kind === 'bye')) return undefined;
    if (thirdPlace) return slots.at(0);
    const order = (played.rounds[match.round] ?? [])
      .filter((candidate) => !candidate.entrants.some((entrant) => entrant.kind === 'bye'))
      .indexOf(match);
    return order === -1 ? undefined : slots.at(order);
  };

  const matchView = (match: KnockoutMatch, name: string): KnockoutMatchView => {
    const result = match.result ?? { sets: emptySets(rules) };
    const key = scheduleKey('knockout', match.round, match.index);
    return {
      round: match.round,
      index: match.index,
      roundName: name,
      entrants: match.entrants,
      result,
      summary: match.summary,
      setWinners: result.sets.map((set) => setWinner(set, rules)),
      notation: [setNotation(result, 0, rules), setNotation(result, 1, rules)],
      playable: match.playable,
      advances: match.advances,
      locked: knockoutMatchLocked(played, match.round, match.index),
      ...scheduleOf(tournament.schedule[key], programSlot(match)),
      cards: tournament.cards[key] ?? [[], []],
      encounter: encounterView(tournament, match.result, rules, key),
    };
  };

  const rounds = played.rounds.map((matches, round) =>
    matches.map((match) => matchView(match, roundName(knockout.size / 2 ** round))),
  );
  const thirdPlace = played.thirdPlace ? matchView(played.thirdPlace, 'Tercer puesto') : null;
  const all = [...rounds.flat(), ...(thirdPlace ? [thirdPlace] : [])];
  return {
    ...knockout,
    rounds,
    thirdPlace,
    champion: played.champion,
    finished: knockoutFinished(played),
    hasResults: anyResults(tournament.knockoutResults),
    playable: all.filter((match) => match.playable).length,
    played: all.filter((match) => match.playable && match.summary.finished).length,
    groupMatches: (tournament.groups ?? []).reduce((sum, group) => sum + matchCount(group), 0),
  };
}

/** Final ranking once the knockout is over (null before). */
/** A single group has no knockout: its table is the competition's final result. */
export function isSingleGroup(scope: Pick<CategoryScope, 'groups'>): boolean {
  return scope.groups?.length === 1;
}

const SINGLE_GROUP_PLACES = ['Campeón', 'Subcampeón', 'Tercer puesto'];

/** Final ranking of a single group, once every match is played (its table, in order). */
function singleGroupRanking(scope: CategoryScope): RankingEntry[] | null {
  const group = scope.groups?.at(0);
  if (!group || !isSingleGroup(scope)) return null;
  const rules = scope.settings.groupRules;
  if (countFinished(group, 0, scope.results, rules) < matchCount(group)) return null;
  return computeGroupTable(group, 0, scope.results, rules)
    .rows.toSorted((a, b) => a.position - b.position)
    .map((row) => ({
      position: row.position,
      player: row.player,
      reached: SINGLE_GROUP_PLACES[row.position - 1] ?? 'Grupo único',
    }));
}

/** «Todos contra todos»: 1st champion, 2nd runner-up, 3rd third, then 4.º puesto, 5.º… */
const roundRobinPlace = (position: number): string =>
  SINGLE_GROUP_PLACES[position - 1] ?? `${String(position)}.º puesto`;

/**
 * Final ranking of «Todos contra todos»: every player at their place in the group's table,
 * once every match is played and no tie is left to draw (null before).
 */
function roundRobinRanking(scope: CategoryScope): RankingEntry[] | null {
  const group = scope.groups?.at(0);
  if (!group || !isSingleGroup(scope)) return null;
  const rules = scope.settings.groupRules;
  if (countFinished(group, 0, scope.results, rules) < matchCount(group)) return null;
  const table = computeGroupTable(group, 0, scope.results, rules);
  if (table.rows.some((row) => row.tieUnresolved)) return null;
  return table.rows
    .toSorted((a, b) => a.position - b.position)
    .map((row) => ({
      position: row.position,
      player: row.player,
      reached: roundRobinPlace(row.position),
    }));
}

function rankingOf(tournament: CategoryScope): RankingEntry[] | null {
  if (playsRoundRobin(tournament)) return roundRobinRanking(tournament);
  if (playsGroupRounds(tournament)) {
    const { groups, results, settings } = tournament;
    return groups ? groupRoundsRanking(splitRounds(groups, results), settings.groupRules) : null;
  }
  if (isSingleGroup(tournament)) return singleGroupRanking(tournament);
  const { groups, results, settings } = tournament;
  const played = knockoutRoundsOf(tournament);
  if (!played) return null;
  // Without groups (doubles), only the bracket ranks.
  const placings = (groups ?? []).flatMap((group, groupIndex) =>
    computeGroupTable(group, groupIndex, results, settings.groupRules).rows.map((row) => ({
      player: row.player,
      position: row.position,
    })),
  );
  return finalRanking(played, placings);
}

function groupStageOf(tournament: CategoryScope, plan: ProgramPlan): GroupStageView | null {
  const { groups, results } = tournament;
  const { groupRules: rules } = tournament.settings;
  if (!groups) return null;
  const rounds = playsGroupRounds(tournament) ? splitRounds(groups, results) : null;
  const roundRobin = playsRoundRobin(tournament);
  // «Grupos sucesivos»: the 1st and 2nd go on, and nobody from the final group (every
  // unresolved tie there needs a draw: it decides the podium). «Todos contra todos»: nobody
  // goes on, its group is the final ranking (every place counts: any tie needs a draw).
  const cutOf = (groupIndex: number): number => {
    if (roundRobin) return 0;
    if (!rounds) return tournament.settings.qualifiersPerGroup;
    const round = storedRoundAt(rounds, groupIndex);
    return round && isFinalRound(round) ? 0 : ROUND_QUALIFIERS;
  };

  const views = groups.map((group, groupIndex): GroupView => {
    const finished = countFinished(group, groupIndex, results, rules);
    const total = matchCount(group);
    const table = computeGroupTable(group, groupIndex, results, rules);
    const unresolved = table.rows.filter((row) => row.tieUnresolved);
    const cut = cutOf(groupIndex);
    const final = (rounds !== null || roundRobin) && cut === 0;
    return {
      name: group.name,
      round: roundOf(group),
      players: group.players,
      matches: pairingsFor(group.players.length).map((pair, index): MatchView => {
        const result = results[matchKey(groupIndex, index)];
        const key = scheduleKey('groups', groupIndex, index);
        return {
          index,
          players: pair,
          result: result ?? { sets: emptySets(rules) },
          summary: summarizeMatch(result, rules),
          setWinners: (result?.sets ?? emptySets(rules)).map((set) => setWinner(set, rules)),
          notation: [setNotation(result, 0, rules), setNotation(result, 1, rules)],
          // Its own schedule, or its own cell in the program, or its group's.
          ...scheduleOf(
            tournament.schedule[key],
            plan.matches.get(groupMatchKey(tournament.category, groupIndex, index)) ??
              plan.groups.get(groupKey(tournament.category, groupIndex)),
          ),
          cards: tournament.cards[key] ?? [[], []],
          encounter: encounterView(tournament, result, rules, key),
        };
      }),
      table,
      finished,
      total,
      complete: finished === total,
      hasResults: groupHasResults(groupIndex, results),
      qualifiers:
        cut === 0
          ? []
          : getQualifiers(group, groupIndex, results, cut, rules).map((row) => row?.player ?? null),
      qualificationPending:
        finished === total &&
        (final
          ? unresolved.length > 0
          : unresolved.some((row) => row.position <= cut) &&
            unresolved.some((row) => row.position > cut)),
    };
  });
  // Players are drawn into the 1st round: later rounds take theirs from it.
  const drawn = rounds ? (rounds.at(0)?.groups ?? []) : groups;

  return {
    groups: views,
    // Individual players (or teams) registered after the draw (or taken out by hand).
    withoutGroup: groupEntrants(tournament).filter(
      (player: Participant) => !locatePlayer(drawn, player),
    ),
    played: views.reduce((sum, group) => sum + group.finished, 0),
    total: views.reduce((sum, group) => sum + group.total, 0),
    hasResults: views.some((group) => group.hasResults),
    knockoutSize:
      rounds || roundRobin
        ? 0
        : bracketSize(groups.length * tournament.settings.qualifiersPerGroup),
  };
}

/** «Grupos sucesivos»: its rounds and the one that can be drawn next (null elsewhere). */
function groupRoundsOf(scope: CategoryScope): GroupRoundsView | null {
  if (!playsGroupRounds(scope) || !scope.groups) return null;
  const rounds = splitRounds(scope.groups, scope.results);
  const last = rounds.at(-1);
  const qualifiers = last ? roundQualifiers(last, scope.settings.groupRules) : null;
  const groupCount = qualifiers
    ? nextRoundGroupCount(qualifiers.length, scope.settings.defaultGroupSize)
    : 0;
  return {
    rounds: rounds.map((round) => ({
      number: round.number,
      name: groupRoundName(round.number - 1),
      first: round.first,
      count: round.groups.length,
      final: isFinalRound(round),
    })),
    next:
      last && qualifiers
        ? {
            number: last.number + 1,
            name: groupRoundName(last.number),
            players: qualifiers.length,
            groupCount,
            final: groupCount === 1,
          }
        : null,
    canDeleteLast: last !== undefined && last.number > 1 && !anyResults(last.results),
  };
}

/** Seeds: before the draw, the top of the ranking for the default group size; after it,
 * player 1 of each group. None if seeding is off. */
function seedsOf(tournament: CategoryScope): Participant[] {
  const { groups, settings } = tournament;
  if (!settings.seeded) return [];
  if (!groups) {
    const players = sortByRanking<Participant>(groupEntrants(tournament), teamRankedOf(settings));
    const groupCount = playsRoundRobin(tournament)
      ? 1
      : groupCountFor(players.length, settings.defaultGroupSize);
    return players.slice(0, groupCount);
  }
  // The draw puts each seed first in its group (player 1): that's who heads it, even when
  // nobody has a ranking. In «Grupos sucesivos», the draw's groups: the 1st round's.
  const drawn = playsGroupRounds(tournament)
    ? groups.filter((group) => roundOf(group) === 1)
    : groups;
  return drawn.flatMap((group) => group.players.slice(0, 1));
}

/** Pairs (or teams) of a competition without groups in its bracket (all before the draw). */
function entrantsInBracket(scope: CategoryScope): Participant[] {
  const { knockout } = scope;
  const entrants = directEntrants(scope);
  if (!knockout) return entrants;
  const ids = new Set(knockout.slots.flatMap((slot) => (slot.kind === 'entry' ? [slot.id] : [])));
  return entrants.filter((entrant) => ids.has(entrant.id));
}

/** Seeds of a bracket without groups: the best pairs (teams) in it by ranking, if seeding is on. */
function directSeeds(scope: CategoryScope): Participant[] {
  if (!scope.settings.seeded) return [];
  const entrants = entrantsInBracket(scope);
  return sortByRanking(entrants, teamRankedOf(scope.settings)).slice(
    0,
    seedCountFor(entrants.length),
  );
}

function categoryView(
  scope: CategoryScope,
  competition: Competition,
  plan: ProgramPlan,
): CategoryView {
  const rounds = playsGroupRounds(scope);
  const roundRobin = playsRoundRobin(scope);
  const singleGroup = isSingleGroup(scope);
  // Its table (single group, everyone against everyone) or the final group (successive
  // rounds) decides it, not a bracket.
  const byGroups = singleGroup || rounds || roundRobin;
  const knockout = byGroups ? null : knockoutOf(scope, plan);
  const direct = playsDirect(scope);
  const entrants = direct ? directEntrants(scope) : [];
  // Doubles with a single pair, or Equipos with a single team (and no bracket): nobody to play,
  // it is the champion.
  const alone =
    direct && !scope.knockout && entrants.length === 1 ? (entrants.at(0) ?? null) : null;
  const ranking: RankingEntry[] | null = alone
    ? [{ position: 1, player: alone, reached: 'Campeón' }]
    : rankingOf(scope);
  const inBracket = new Set(direct ? entrantsInBracket(scope) : []);
  return {
    name: competition.key,
    modality: competition.modality,
    category: competition.category,
    division: competition.division,
    registered: scope.players.length + scope.pairs.length + scope.teams.length,
    pairs: scope.pairs,
    teams: scope.teams,
    direct,
    withoutBracket: entrants.filter((entrant) => !inBracket.has(entrant)),
    seedIds: (direct ? directSeeds(scope) : seedsOf(scope)).map((seed) => seed.id),
    groupStage: groupStageOf(scope, plan),
    groupRounds: groupRoundsOf(scope),
    knockout,
    ranking,
    singleGroup,
    champion: alone ?? (byGroups ? (ranking?.at(0)?.player ?? null) : (knockout?.champion ?? null)),
    finished: alone !== null || (byGroups ? ranking !== null : (knockout?.finished ?? false)),
  };
}

export function tournamentView(tournament: Tournament): TournamentView {
  const plan = programPlan(tournament.program);
  return {
    id: tournament.id,
    name: tournament.name,
    ownerId: tournament.ownerId,
    settings: settingsOf(tournament),
    players: tournament.players,
    pairs: tournament.pairs,
    teams: tournament.teams,
    nextBib: nextFreeBib(tournament.players),
    categories: competitionsOf(tournament.settings).map((competition) =>
      categoryView(scopeOf(tournament, competition.key), competition, plan),
    ),
    program: tournament.program,
    eventCodes: tournament.eventCodes,
  };
}

/**
 * What «Mi perfil» adds up of a tournament: its matches played (groups and knockout) and
 * whether it is over (something drawn, and every competition with players has its result).
 * Stored on every save (db/tournamentMapper.ts), so the account's summary is one query.
 */
export function tournamentSummary(tournament: Tournament): { played: number; finished: boolean } {
  const plan = programPlan(tournament.program);
  const categories = competitionsOf(tournament.settings).map((competition) =>
    categoryView(scopeOf(tournament, competition.key), competition, plan),
  );
  return {
    played: categories.reduce(
      (sum, competition) =>
        sum + (competition.groupStage?.played ?? 0) + (competition.knockout?.played ?? 0),
      0,
    ),
    finished:
      categories.some((competition) => competition.groupStage) &&
      categories.every((competition) => competition.finished || competition.registered === 0),
  };
}

/** `teamRanked`: how many of a team's best rankings make its seeding (Equipos). */
export function drawPreview(
  players: Participant[],
  groupSize: number,
  seeded = true,
  teamRanked = TEAM_RANKED_PLAYERS,
): DrawPreview {
  const groupCount = groupCountFor(players.length, groupSize);
  const sizes = groupSizes(players.length, groupCount);
  return {
    groupSize,
    groupCount,
    sizes,
    seeds: seeded ? sortByRanking(players, teamRanked).slice(0, groupCount) : [],
    orders: [...new Set(sizes)]
      .sort((a, b) => a - b)
      .map((size) => ({ size, pairs: [...pairingsFor(size)] })),
  };
}

/** What only the organizer sees: the players' documents and the owner's account. */
const PRIVATE_FIELDS = new Set(['document', 'ownerId']);

/** The tournament as anyone but its organizer gets it (see `sharedView`). */
export type SharedTournamentView = Omit<TournamentView, 'ownerId'>;

/**
 * The tournament for everyone who isn't its organizer (the public page, the broadcast's team,
 * the referee's link): without the players' documents nor the owner's account, wherever they
 * are (groups, brackets, pairs and teams carry players too), and each card without its reason
 * (the umpire's note).
 */
export function sharedView(tournament: Tournament): SharedTournamentView {
  const json = JSON.stringify(tournamentView(tournament), (key, value: unknown) => {
    if (key === 'reason') return null;
    return PRIVATE_FIELDS.has(key) ? undefined : value;
  });
  return JSON.parse(json) as SharedTournamentView;
}

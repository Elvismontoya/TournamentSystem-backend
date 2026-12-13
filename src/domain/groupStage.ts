// Group stage rules (table tennis): draw, match order, set/match results, standings and
// ITTF tie-breaks, manual group changes. A group holds players (Individual) or teams
// (Equipos: each "match" is an encounter of several matches). Pure functions: no UI, no
// database, no HTTP.

import {
  delegationsOf,
  rankingOf,
  sameDelegation,
  sortByRanking,
  TEAM_RANKED_PLAYERS,
  type Participant,
  type Player,
} from './players.ts';

export interface Group<P extends Participant = Player> {
  name: string;
  /** Index + 1 is the participant's number inside the group (1 = seeded one). */
  players: P[];
  /**
   * Order (player ids, best first) drawn by the organizer for a tie no criterion could
   * break. Used only for a tie whose players are all in it.
   */
  tieOrder?: string[];
  /**
   * Round of groups it belongs to («Grupos sucesivos»: 2 = made of the 1st round's qualifiers…).
   * Missing = 1, the draw's (every other format has only that one).
   */
  round?: number;
}

/** Points of one set: [first player, second player]; null = not entered yet. */
export type SetScore = [number | null, number | null];

/** Sets won by each player at the end of a match ("3-1"); null = not entered yet. */
export type FinalScore = [number | null, number | null];

/** What was entered for one match between two players (or pairs). */
export interface GameResult {
  /** Points of each set (scoring "points"). */
  sets: SetScore[];
  /** Final score in sets only (scoring "sets"). */
  score?: FinalScore;
  /** Side (0 = first player, 1 = second) that didn't show up: the other wins by walkover. */
  walkover?: 0 | 1;
}

/**
 * Who plays an encounter between two teams. First the toss on the lineup sheet tells which
 * team is ABC and which XYZ (`abc`: the side of the match that is ABC; null = not told yet).
 * Then each captain hands in its players (ids, by side of the match) at A, B, C or X, Y, Z, in
 * that order (A, B / X, Y in the Corbillon system); null = not handed in yet. The doubles of
 * each side are told later (when they play), and so is, in the Copa olímpica, who plays «A o
 * B» (match 4) and «X o Y» (match 5): the referee enters them by hand.
 */
export interface TeamLineup {
  abc: 0 | 1 | null;
  players: [string[] | null, string[] | null];
  doubles: [[string, string] | null, [string, string] | null];
  /**
   * Copa olímpica, by side of the match: the ABC team's «A o B» (match 4) and the XYZ team's
   * «X o Y» (match 5); null = not told.
   */
  chosen: [string | null, string | null];
}

/**
 * What was entered for one match: a match between two players (or pairs), or an encounter
 * between two teams (`lineup` and `games` set; `walkover` = a team that didn't show up).
 */
export interface MatchResult extends GameResult {
  /** Encounter: who plays at each position. */
  lineup?: TeamLineup;
  /** Encounter: its matches, in the system's order (null or missing = nothing entered). */
  games?: (GameResult | null)[];
}

/** Matches of an encounter between two teams, and how many win it. */
export const ENCOUNTER_GAMES = 5;
export const ENCOUNTER_GAMES_TO_WIN = 3;

/** True for an encounter between two teams (as opposed to a match between two players). */
export function isEncounter(result: MatchResult | undefined): boolean {
  return result?.games !== undefined || result?.lineup !== undefined;
}

/** Results per match, keyed by matchKey(). */
export type Results = Partial<Record<string, MatchResult>>;

/** A match inside a group: indexes of the two players (0 = player 1). */
export type Pairing = readonly [number, number];

export const MIN_GROUP_SIZE = 3;
export const MAX_GROUP_SIZE = 6;
/** Players per group suggested when drawing (and used to pick seeds before the draw). */
export const DEFAULT_GROUP_SIZE = 4;

/** Group of 3: 1-3, 1-2, 2-3. */
const ORDER_3: readonly Pairing[] = [
  [0, 2],
  [0, 1],
  [1, 2],
];

/** Group of 4 (organizer's order): 1-3, 2-4, 1-2, 3-4, 1-4, 2-3. */
const ORDER_4: readonly Pairing[] = [
  [0, 2],
  [1, 3],
  [0, 1],
  [2, 3],
  [0, 3],
  [1, 2],
];

/** Round-robin by the circle method (Berger tables), one round after another. */
function bergerPairings(size: number): Pairing[] {
  const slots = size % 2 === 0 ? size : size + 1; // odd sizes get a bye slot
  const order = Array.from({ length: slots }, (_, index) => index);
  const pairs: Pairing[] = [];
  for (let round = 0; round < slots - 1; round++) {
    for (let index = 0; index < slots / 2; index++) {
      const a = order[index] ?? 0;
      const b = order[slots - 1 - index] ?? 0;
      if (a < size && b < size) pairs.push(a < b ? [a, b] : [b, a]);
    }
    const last = order.pop();
    if (last !== undefined) order.splice(1, 0, last); // keep the first fixed, rotate the rest
  }
  return pairs;
}

/** Match order for a group of `size` players (3-6). */
export function pairingsFor(size: number): readonly Pairing[] {
  if (size === 3) return ORDER_3;
  if (size === 4) return ORDER_4;
  return bergerPairings(size);
}

/**
 * How many groups to make for a chosen group size. No group is bigger than the chosen
 * size: when it doesn't divide exactly, some groups get one player less. Only if that
 * would leave groups under the minimum (3) do some groups get one more instead.
 * E.g. 16 players: size 3 → 5 groups (4,3,3,3,3); 4 → 4 (4,4,4,4); 5 → 4 (4,4,4,4);
 * 6 → 3 (6,5,5).
 */
export function groupCountFor(players: number, size: number): number {
  const notBigger = Math.max(1, Math.ceil(players / size));
  if (Math.floor(players / notBigger) >= MIN_GROUP_SIZE) return notBigger;
  return Math.max(1, Math.floor(players / size));
}

/**
 * Sizes of each group when `players` are dealt into `groupCount` groups. When they don't
 * divide evenly, the groups with one player more are the LAST ones (16 in 5 groups: 3, 3,
 * 3, 3, 4), as in the federation's draws: the top seeds' groups are the smallest.
 */
export function groupSizes(players: number, groupCount: number): number[] {
  const base = Math.floor(players / groupCount);
  const extra = players % groupCount;
  return Array.from(
    { length: groupCount },
    (_, index) => base + (index >= groupCount - extra ? 1 : 0),
  );
}

/**
 * What is entered for each match: the points of every set ("points": 11-8, 9-11…) or only
 * the final score in sets ("sets": 3-1). With "sets" there are no game points, so the
 * point-ratio tie-break doesn't apply.
 */
export type Scoring = 'points' | 'sets';

/** How a group match is played and scored (set in the tournament's Configuración). */
export interface GroupRules {
  /** Best of N sets (odd). */
  setsPerMatch: number;
  scoring: Scoring;
  /** Points to win a set (only with scoring "points"). */
  gamePoints: number;
  /** Minimum lead to win a set (2 = "deuce" past gamePoints - 1). */
  winMargin: number;
  /** Group points per result. */
  points: { win: number; loss: number; walkover: number };
}

/** ITTF defaults: best of 5, sets to 11 by 2; win 2, loss 1, no-show 0. */
export const DEFAULT_RULES: GroupRules = {
  setsPerMatch: 5,
  scoring: 'points',
  gamePoints: 11,
  winMargin: 2,
  points: { win: 2, loss: 1, walkover: 0 },
};

/** Sets needed to win a best-of-`setsPerMatch` match. */
export function setsToWin(rules: GroupRules): number {
  return Math.ceil(rules.setsPerMatch / 2);
}

export function matchKey(groupIndex: number, matchIndex: number): string {
  return `${String(groupIndex)}-${String(matchIndex)}`;
}

export function emptySets(rules: GroupRules = DEFAULT_RULES): SetScore[] {
  return Array.from({ length: rules.setsPerMatch }, (): SetScore => [null, null]);
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]] as [T, T];
  }
  return result;
}

/**
 * Delegations with more than one player in the group (as written on the first of them).
 * Allowed, but best avoided: the draw spreads delegations as much as it can.
 */
export function delegationClashes(group: Group<Participant>): string[] {
  const seen = new Map<string, { name: string; count: number }>();
  for (const participant of group.players) {
    for (const { key, name } of delegationsOf(participant)) {
      const entry = seen.get(key);
      if (entry) entry.count++;
      else seen.set(key, { name, count: 1 });
    }
  }
  return [...seen.values()].filter((entry) => entry.count > 1).map((entry) => entry.name);
}

/** A participant with no real delegation: it never clashes with anyone. */
const withoutDelegation = (participant: Participant) => delegationsOf(participant).length === 0;

/**
 * Snake draw ("serpiente") by ranking: the best `groupCount` players head one group each
 * (seed 1 → group 1 … seed 4 → group 4), the next row goes back (group 4 → group 1), the next
 * one forward again, and so on. Players with the same ranking (or none) are in random order
 * among themselves. With `seeded` false there are no levels: see drawWithoutSeeds.
 * Delegations are kept apart within each row (same level): a player whose snake group already
 * has someone of their delegation trades places with another player of the same row, when
 * that avoids it. Seeds never move. Group sizes are as `groupSizes` (first groups larger).
 * Teams are drawn the same way (`teamRanked`: see rankingOf).
 */
export function drawGroups<P extends Participant>(
  players: P[],
  groupCount: number,
  random: () => number = Math.random,
  seeded = true,
  teamRanked: number = TEAM_RANKED_PLAYERS,
): Group<P>[] {
  if (!seeded) return drawWithoutSeeds(players, groupCount, random);
  // Shuffled first, then a stable sort: ties in ranking end up in random order.
  const order = sortByRanking(shuffle(players, random), teamRanked);
  const groups: Group<P>[] = Array.from({ length: groupCount }, (_, index) => ({
    name: String(index + 1),
    players: [],
  }));
  const capacity = groupSizes(players.length, groupCount);

  // Rows of the snake: which groups get a player in each row, in snake order.
  let next = 0;
  for (let row = 0; next < order.length; row++) {
    const indexes = Array.from({ length: groupCount }, (_, index) => index);
    if (row % 2 === 1) indexes.reverse(); // odd rows come back N → 1
    const slots = indexes.filter((index) => row < (capacity[index] ?? 0));
    const rowPlayers = order.slice(next, next + slots.length);
    next += slots.length;
    // The first row is the seeds: one per group, in order.
    const placed = row === 0 ? rowPlayers : assignRow(groups, slots, rowPlayers);
    slots.forEach((index, at) => {
      const player = placed.at(at);
      if (player) groups[index]?.players.push(player);
    });
  }
  return groups;
}

/**
 * Who goes to each slot of a snake row: each player prefers their own slot (the snake's),
 * then the nearest ones, and only goes where no one of their delegation is yet (a maximum
 * bipartite matching, so a clash only stays when it can't be avoided).
 */
function assignRow<P extends Participant>(groups: Group<P>[], slots: number[], players: P[]): P[] {
  const fits = (player: P, slot: number) => {
    const group = groups.at(slots[slot] ?? -1);
    return (
      withoutDelegation(player) || !group?.players.some((member) => sameDelegation(member, player))
    );
  };
  const preferences = players.map((_, own) =>
    slots.map((_, slot) => slot).sort((a, b) => Math.abs(a - own) - Math.abs(b - own)),
  );
  const owner: (number | undefined)[] = slots.map(() => undefined);
  const tryPlace = (player: number, seen: boolean[]): boolean => {
    for (const slot of preferences[player] ?? []) {
      const who = players.at(player);
      if (seen[slot] || !who || !fits(who, slot)) continue;
      seen[slot] = true;
      const current = owner[slot];
      if (current === undefined || tryPlace(current, seen)) {
        owner[slot] = player;
        return true;
      }
    }
    return false;
  };
  const unplaced = players.map((_, index) => index).filter((index) => !tryPlace(index, []));
  // A clash that can't be avoided: the rest take the free slots in order.
  return slots
    .map((_, slot) => {
      const index = owner[slot] ?? unplaced.shift();
      return index === undefined ? undefined : players[index];
    })
    .filter((player): player is P => player !== undefined);
}
/**
 * Draw without seeds (ranking not used): everyone at random, spreading delegations. Players
 * of the biggest delegations go first, each to a group with the fewest of their delegation
 * (then the emptiest, then at random); swaps between any two groups fix what's left.
 */
function drawWithoutSeeds<P extends Participant>(
  players: P[],
  groupCount: number,
  random: () => number,
): Group<P>[] {
  const groups: Group<P>[] = Array.from({ length: groupCount }, (_, index) => ({
    name: String(index + 1),
    players: [],
  }));
  const capacity = groupSizes(players.length, groupCount);
  const size = new Map<string, number>();
  for (const player of players) {
    for (const { key } of delegationsOf(player)) size.set(key, (size.get(key) ?? 0) + 1);
  }
  const sizeOf = (player: P) =>
    Math.max(0, ...delegationsOf(player).map(({ key }) => size.get(key) ?? 0));
  const order = shuffle(players, random).sort((a, b) => sizeOf(b) - sizeOf(a));
  for (const player of order) {
    const same = (group: Group<P>) =>
      group.players.filter((member) => sameDelegation(member, player)).length;
    const open = groups.filter((group, index) => group.players.length < (capacity[index] ?? 0));
    const fewest = Math.min(...open.map(same));
    const candidates = open.filter((group) => same(group) === fewest);
    const smallest = Math.min(...candidates.map((group) => group.players.length));
    const best = candidates.filter((group) => group.players.length === smallest);
    (best.at(Math.floor(random() * best.length)) ?? open.at(0))?.players.push(player);
  }
  spreadDelegations(groups);
  return groups;
}

/** Pairs of participants of the same delegation inside a group. */
function clashPairs(group: Group<Participant>): number {
  let count = 0;
  group.players.forEach((a, index) => {
    for (const b of group.players.slice(index + 1)) if (sameDelegation(a, b)) count++;
  });
  return count;
}

/** Swaps participants between groups whenever that leaves fewer same-delegation pairs. */
function spreadDelegations<P extends Participant>(groups: Group<P>[]): void {
  let improved = true;
  while (improved) {
    improved = false;
    search: for (const first of groups) {
      if (clashPairs(first) === 0) continue;
      for (const [i, a] of first.players.entries()) {
        if (withoutDelegation(a)) continue;
        for (const second of groups) {
          if (second === first) continue;
          for (const [j, b] of second.players.entries()) {
            const before = clashPairs(first) + clashPairs(second);
            first.players[i] = b;
            second.players[j] = a;
            if (clashPairs(first) + clashPairs(second) < before) {
              improved = true;
              break search;
            }
            first.players[i] = a;
            second.players[j] = b;
          }
        }
      }
    }
  }
}
/** Index of the set winner (0 or 1), or null if the score isn't a valid finished set. */
export function setWinner(
  [first, second]: SetScore,
  rules: GroupRules = DEFAULT_RULES,
): 0 | 1 | null {
  if (first === null || second === null) return null;
  const { gamePoints, winMargin } = rules;
  const high = Math.max(first, second);
  const low = Math.min(first, second);
  // Reaching gamePoints wins with the margin; past it, only by exactly the margin.
  const valid =
    high === gamePoints
      ? low <= gamePoints - winMargin
      : high > gamePoints && high - low === winMargin;
  if (!valid) return null;
  return first > second ? 0 : 1;
}

export interface MatchSummary {
  /** Sets won by each player (in an encounter: matches won by each team). */
  sets: [number, number];
  /**
   * Encounter only: sets won by each team in its decided matches (a tie-break between teams,
   * after the matches).
   */
  subSets?: [number, number];
  /** Game points won by each player in the decided sets. */
  points: [number, number];
  /** Number of sets that count toward the result. */
  decidedSets: number;
  started: boolean;
  finished: boolean;
  winner: 0 | 1 | null;
  /** True when the match was decided by walkover (no-show). */
  walkover: boolean;
}

/** A walkover counts as a straight win (e.g. 3-0, 11-0 each) for tie-breaks (common regulation). */
function walkoverSummary(absent: 0 | 1, rules: GroupRules): MatchSummary {
  const winner = absent === 0 ? 1 : 0;
  const toWin = setsToWin(rules);
  const sets: [number, number] = [0, 0];
  const points: [number, number] = [0, 0];
  sets[winner] = toWin;
  if (rules.scoring === 'points') points[winner] = rules.gamePoints * toWin;
  return {
    sets,
    points,
    decidedSets: toWin,
    started: true,
    finished: true,
    winner,
    walkover: true,
  };
}

/** Valid final score: one side reached the sets to win, the other has fewer. */
export function validFinalScore([first, second]: FinalScore, rules: GroupRules): boolean {
  if (first === null || second === null) return false;
  const toWin = setsToWin(rules);
  return Math.max(first, second) === toWin && Math.min(first, second) < toWin;
}

/** A match entered as a final score in sets (scoring "sets"): no game points. */
function finalScoreSummary(score: FinalScore | undefined, rules: GroupRules): MatchSummary {
  const started = score !== undefined && (score[0] !== null || score[1] !== null);
  if (!score || !validFinalScore(score, rules)) {
    return {
      sets: [0, 0],
      points: [0, 0],
      decidedSets: 0,
      started,
      finished: false,
      winner: null,
      walkover: false,
    };
  }
  const sets: [number, number] = [score[0] ?? 0, score[1] ?? 0];
  return {
    sets,
    points: [0, 0],
    decidedSets: sets[0] + sets[1],
    started: true,
    finished: true,
    winner: sets[0] > sets[1] ? 0 : 1,
    walkover: false,
  };
}

/**
 * An encounter between two teams: its matches count in order until a team wins 3 (the rest
 * aren't played; anything entered in them doesn't count). A team that didn't show up loses
 * 3-0, each match as a walkover.
 */
function encounterSummary(result: MatchResult, rules: GroupRules): MatchSummary {
  const won: [number, number] = [0, 0];
  const subSets: [number, number] = [0, 0];
  const points: [number, number] = [0, 0];
  if (result.walkover !== undefined) {
    const game = walkoverSummary(result.walkover, rules);
    const winner = game.winner ?? 0;
    won[winner] = ENCOUNTER_GAMES_TO_WIN;
    subSets[winner] = game.sets[winner] * ENCOUNTER_GAMES_TO_WIN;
    points[winner] = game.points[winner] * ENCOUNTER_GAMES_TO_WIN;
    return { ...game, sets: won, subSets, points, decidedSets: ENCOUNTER_GAMES_TO_WIN };
  }
  let started = false;
  let decided = 0;
  for (const game of (result.games ?? []).slice(0, ENCOUNTER_GAMES)) {
    if (won[0] === ENCOUNTER_GAMES_TO_WIN || won[1] === ENCOUNTER_GAMES_TO_WIN) break;
    const summary = summarizeMatch(game ?? undefined, rules);
    if (summary.started) started = true;
    if (summary.winner === null) continue;
    won[summary.winner]++;
    subSets[0] += summary.sets[0];
    subSets[1] += summary.sets[1];
    points[0] += summary.points[0];
    points[1] += summary.points[1];
    decided++;
  }
  const finished = won[0] === ENCOUNTER_GAMES_TO_WIN || won[1] === ENCOUNTER_GAMES_TO_WIN;
  return {
    sets: won,
    subSets,
    points,
    decidedSets: decided,
    started,
    finished,
    winner: finished ? (won[0] > won[1] ? 0 : 1) : null,
    walkover: false,
  };
}

/**
 * How a match stands: sets won, game points, finished, winner. An encounter between two teams
 * (see isEncounter) counts its matches instead: `sets` are the matches each team won.
 */
export function summarizeMatch(
  result: MatchResult | undefined,
  rules: GroupRules = DEFAULT_RULES,
): MatchSummary {
  if (result && isEncounter(result)) return encounterSummary(result, rules);
  if (result?.walkover !== undefined) return walkoverSummary(result.walkover, rules);
  if (rules.scoring === 'sets') return finalScoreSummary(result?.score, rules);
  // A final score entered under the other mode still counts as "something was entered".
  const scoreStarted = result?.score?.some((value) => value !== null) ?? false;

  const toWin = setsToWin(rules);
  const won: [number, number] = [0, 0];
  const points: [number, number] = [0, 0];
  let decidedSets = 0;
  let started = scoreStarted;

  for (const set of result?.sets ?? []) {
    if (set[0] !== null || set[1] !== null) started = true;
    if (won[0] === toWin || won[1] === toWin) continue;
    const winner = setWinner(set, rules);
    if (winner === null) continue;
    won[winner]++;
    points[0] += set[0] ?? 0;
    points[1] += set[1] ?? 0;
    decidedSets++;
  }

  const finished = won[0] === toWin || won[1] === toWin;
  return {
    sets: won,
    points,
    decidedSets,
    started,
    finished,
    winner: finished ? (won[0] > won[1] ? 0 : 1) : null,
    walkover: false,
  };
}

/**
 * Scoresheet shorthand from one player's side: a won set shows the opponent's points
 * ("5"), a lost set shows the player's own points as negative ("-9"). E.g. "5, -9, 6, 3".
 * A walkover shows "W.O.".
 */
export function setNotation(
  result: MatchResult | undefined,
  side: 0 | 1,
  rules: GroupRules = DEFAULT_RULES,
): string {
  if (result?.walkover !== undefined) return 'W.O.';
  const other = side === 0 ? 1 : 0;
  if (rules.scoring === 'sets') {
    // Only the final score: "3-1" from this player's side.
    const score = result?.score;
    if (!score || !validFinalScore(score, rules)) return '';
    return `${String(score[side] ?? 0)}-${String(score[other] ?? 0)}`;
  }
  const toWin = setsToWin(rules);
  const parts: string[] = [];
  let won: [number, number] = [0, 0];
  for (const set of result?.sets ?? []) {
    if (won[0] === toWin || won[1] === toWin) break;
    const winner = setWinner(set, rules);
    if (winner === null) continue;
    won = winner === 0 ? [won[0] + 1, won[1]] : [won[0], won[1] + 1];
    parts.push(winner === side ? String(set[other] ?? 0) : `-${String(set[side] ?? 0)}`);
  }
  return parts.join(', ');
}

/**
 * Finds the match between two players of a group of `size` and from which side
 * `rowIndex` plays.
 */
export function findMatch(
  size: number,
  rowIndex: number,
  colIndex: number,
): { matchIndex: number; side: 0 | 1 } | null {
  const pairings = pairingsFor(size);
  const matchIndex = pairings.findIndex(
    ([a, b]) => (a === rowIndex && b === colIndex) || (a === colIndex && b === rowIndex),
  );
  if (matchIndex === -1) return null;
  return { matchIndex, side: pairings[matchIndex]?.[0] === rowIndex ? 0 : 1 };
}

export interface StandingRow<P extends Participant = Player> {
  /** The player (or team). */
  player: P;
  /** Player's number inside the group (1-6). */
  number: number;
  played: number;
  won: number;
  lost: number;
  /** Sets won and lost (teams: matches won and lost in their encounters). */
  setsFor: number;
  setsAgainst: number;
  /** Teams only: sets won and lost in their encounters' matches (0 for players). */
  subSetsFor: number;
  subSetsAgainst: number;
  pointsFor: number;
  pointsAgainst: number;
  /** Group points (by default 2 per win, 1 per loss, 0 per W.O.). */
  points: number;
  /** Current position (1 = leader). */
  position: number;
  /** True when the player is in a tie that no criterion could break (needs a draw). */
  tieUnresolved: boolean;
}

/**
 * Criterion that broke a tie: 'draw' when every criterion was equal and the organizer set the
 * order (by a draw); 'unresolved' while that order is missing.
 */
export type TieCriterion =
  | 'matchPoints'
  | 'sets'
  /** Teams: sets of their encounters' matches (`sets` are those matches). */
  | 'subSets'
  | 'points'
  | 'draw'
  | 'unresolved';

/** Results of the tied players counting only the matches played between them. */
export interface TieStats<P extends Participant = Player> {
  row: StandingRow<P>;
  matchPoints: number;
  /** Sets (teams: matches) won and lost. */
  setsWon: number;
  setsLost: number;
  /** Teams only: sets of their matches. */
  subSetsWon: number;
  subSetsLost: number;
  pointsWon: number;
  pointsLost: number;
}

export interface TieDetail<P extends Participant = Player> {
  /** Group points shared by the tied players. */
  points: number;
  /** Tied players in their final order, with their results between them. */
  players: TieStats<P>[];
  decidedBy: TieCriterion;
}

export interface GroupTable<P extends Participant = Player> {
  /** Rows in the group's player order (1-4), each with its position. */
  rows: StandingRow<P>[];
  /** Every tie on group points (2 or more players), resolved or not. */
  ties: TieDetail<P>[];
}

interface DecidedMatch<P extends Participant> {
  home: StandingRow<P>;
  away: StandingRow<P>;
  summary: MatchSummary;
}

/** Results of `players` counting only the matches between them. */
function statsBetween<P extends Participant>(
  players: StandingRow<P>[],
  decided: DecidedMatch<P>[],
  { points: score }: GroupRules,
): TieStats<P>[] {
  const stats = players.map((row): TieStats<P> => ({
    row,
    matchPoints: 0,
    setsWon: 0,
    setsLost: 0,
    subSetsWon: 0,
    subSetsLost: 0,
    pointsWon: 0,
    pointsLost: 0,
  }));
  const find = (row: StandingRow<P>) => stats.find((entry) => entry.row === row);

  for (const { home, away, summary } of decided) {
    const h = find(home);
    const a = find(away);
    if (!h || !a) continue;
    h.setsWon += summary.sets[0];
    h.setsLost += summary.sets[1];
    a.setsWon += summary.sets[1];
    a.setsLost += summary.sets[0];
    const [homeSubSets, awaySubSets] = summary.subSets ?? [0, 0];
    h.subSetsWon += homeSubSets;
    h.subSetsLost += awaySubSets;
    a.subSetsWon += awaySubSets;
    a.subSetsLost += homeSubSets;
    h.pointsWon += summary.points[0];
    h.pointsLost += summary.points[1];
    a.pointsWon += summary.points[1];
    a.pointsLost += summary.points[0];
    const lossPoints = summary.walkover ? score.walkover : score.loss;
    h.matchPoints += summary.winner === 0 ? score.win : lossPoints;
    a.matchPoints += summary.winner === 1 ? score.win : lossPoints;
  }
  return stats;
}

/** Sort comparator for won/lost ratios (higher first), without dividing by zero. */
function compareRatio(aWon: number, aLost: number, bWon: number, bLost: number): number {
  return bWon * aLost - aWon * bLost;
}

const TIE_CRITERIA: [
  Exclude<TieCriterion, 'draw' | 'unresolved'>,
  (a: TieStats<Participant>, b: TieStats<Participant>) => number,
][] = [
  ['matchPoints', (a, b) => b.matchPoints - a.matchPoints],
  ['sets', (a, b) => compareRatio(a.setsWon, a.setsLost, b.setsWon, b.setsLost)],
  ['subSets', (a, b) => compareRatio(a.subSetsWon, a.subSetsLost, b.subSetsWon, b.subSetsLost)],
  ['points', (a, b) => compareRatio(a.pointsWon, a.pointsLost, b.pointsWon, b.pointsLost)],
];

/** Ranking order (best first) for players no result separates. */
const byRanking = (a: StandingRow<Participant>, b: StandingRow<Participant>) =>
  (rankingOf(b.player) ?? 0) - (rankingOf(a.player) ?? 0);

/**
 * ITTF tie-break: order tied players using ONLY the matches between them —
 * match points → set ratio → point ratio (only when set points are entered). Teams: match
 * points → ratio of matches → of sets → of points. When a criterion separates some players
 * but leaves others still tied, the remaining ones restart from match points among themselves.
 */
function resolveTie<P extends Participant>(
  players: StandingRow<P>[],
  decided: DecidedMatch<P>[],
  rules: GroupRules,
  /** The organizer's order for a tie nothing breaks (the group's `tieOrder`). */
  tieOrder: string[] = [],
): { order: StandingRow<P>[]; decidedBy: TieCriterion } {
  const stats = statsBetween(players, decided, rules);
  const teams = decided.some(({ summary }) => summary.subSets !== undefined);
  const criteria = TIE_CRITERIA.filter(
    ([criterion]) =>
      (criterion !== 'points' || rules.scoring === 'points') && (criterion !== 'subSets' || teams),
  );

  for (const [criterion, compare] of criteria) {
    const sorted = stats.toSorted(compare);
    const buckets: TieStats<P>[][] = [];
    for (const entry of sorted) {
      const last = buckets.at(-1);
      if (last && compare(last[0] ?? entry, entry) === 0) last.push(entry);
      else buckets.push([entry]);
    }
    if (buckets.length === 1) continue; // everyone equal on this criterion

    const order = buckets.flatMap((bucket) =>
      bucket.length === 1
        ? bucket.map((entry) => entry.row)
        : resolveTie(
            bucket.map((entry) => entry.row),
            decided,
            rules,
            tieOrder,
          ).order,
    );
    return { order, decidedBy: criterion };
  }

  // Nothing separates them: the order the organizer drew, when it covers all of them.
  const drawn = players.map((row) => tieOrder.indexOf(row.player.id));
  if (drawn.every((index) => index !== -1)) {
    return {
      order: players.toSorted(
        (a, b) => tieOrder.indexOf(a.player.id) - tieOrder.indexOf(b.player.id),
      ),
      decidedBy: 'draw',
    };
  }
  // Otherwise it's unresolved (to be settled by a draw); keep ranking order meanwhile.
  for (const row of players) row.tieUnresolved = true;
  return { order: players.toSorted(byRanking), decidedBy: 'unresolved' };
}

/**
 * Group table: rows in the group's player order (1-4) with positions, plus the detail
 * of every tie on group points (points per `rules`); ties follow resolveTie().
 */
export function computeGroupTable<P extends Participant = Player>(
  group: Group<P>,
  groupIndex: number,
  results: Results,
  rules: GroupRules = DEFAULT_RULES,
): GroupTable<P> {
  const rows: StandingRow<P>[] = group.players.map((player, index) => ({
    player,
    number: index + 1,
    played: 0,
    won: 0,
    lost: 0,
    setsFor: 0,
    setsAgainst: 0,
    subSetsFor: 0,
    subSetsAgainst: 0,
    pointsFor: 0,
    pointsAgainst: 0,
    points: 0,
    position: 0,
    tieUnresolved: false,
  }));
  const decided: DecidedMatch<P>[] = [];

  pairingsFor(group.players.length).forEach(([first, second], matchIndex) => {
    const home = rows[first];
    const away = rows[second];
    const summary = summarizeMatch(results[matchKey(groupIndex, matchIndex)], rules);
    if (!summary.finished) return;

    home.played++;
    away.played++;
    home.setsFor += summary.sets[0];
    home.setsAgainst += summary.sets[1];
    away.setsFor += summary.sets[1];
    away.setsAgainst += summary.sets[0];
    const [homeSubSets, awaySubSets] = summary.subSets ?? [0, 0];
    home.subSetsFor += homeSubSets;
    home.subSetsAgainst += awaySubSets;
    away.subSetsFor += awaySubSets;
    away.subSetsAgainst += homeSubSets;
    home.pointsFor += summary.points[0];
    home.pointsAgainst += summary.points[1];
    away.pointsFor += summary.points[1];
    away.pointsAgainst += summary.points[0];

    const [winner, loser] = summary.winner === 0 ? [home, away] : [away, home];
    winner.won++;
    winner.points += rules.points.win;
    loser.lost++;
    loser.points += summary.walkover ? rules.points.walkover : rules.points.loss;
    decided.push({ home, away, summary });
  });

  // Group by points (highest first); players sharing points go through the tie-break.
  const ranked: StandingRow<P>[] = [];
  const ties: TieDetail<P>[] = [];
  const pointValues = [...new Set(rows.map((row) => row.points))].sort((a, b) => b - a);
  for (const points of pointValues) {
    const tied = rows.filter((row) => row.points === points);
    if (tied.length === 1 || points === 0) {
      ranked.push(...tied.toSorted(byRanking));
      continue;
    }
    const { order, decidedBy } = resolveTie(tied, decided, rules, group.tieOrder);
    ranked.push(...order);
    const stats = statsBetween(tied, decided, rules);
    ties.push({
      points,
      decidedBy,
      players: order.flatMap((row) => stats.filter((entry) => entry.row === row)),
    });
  }
  for (const row of rows) row.position = ranked.indexOf(row) + 1;
  return { rows, ties };
}

/**
 * The players finishing 1st, 2nd… (`count` places) once the group is finished; null for a
 * place that isn't decided yet (group unfinished, or an unresolved tie across the cut).
 */
export function getQualifiers<P extends Participant = Player>(
  group: Group<P>,
  groupIndex: number,
  results: Results,
  count: number,
  rules: GroupRules = DEFAULT_RULES,
): (StandingRow<P> | null)[] {
  const empty = Array.from({ length: count }, () => null);
  if (countFinished(group, groupIndex, results, rules) < pairingsFor(group.players.length).length) {
    return empty;
  }

  const { rows } = computeGroupTable(group, groupIndex, results, rules);
  const unresolved = rows.filter((row) => row.tieUnresolved);
  const pending =
    unresolved.some((row) => row.position <= count) &&
    unresolved.some((row) => row.position > count);

  return Array.from({ length: count }, (_, index) => {
    const row = rows.find((candidate) => candidate.position === index + 1);
    return !row || (pending && row.tieUnresolved) ? null : row;
  });
}

/** Rows in the group's player order (1-4) with each player's position. */
export function computeStandings<P extends Participant = Player>(
  group: Group<P>,
  groupIndex: number,
  results: Results,
  rules: GroupRules = DEFAULT_RULES,
): StandingRow<P>[] {
  return computeGroupTable(group, groupIndex, results, rules).rows;
}

/** True when any match of the group has something entered (sets or a walkover). */
export function groupHasResults(groupIndex: number, results: Results): boolean {
  const prefix = `${String(groupIndex)}-`;
  return Object.entries(results).some(
    ([key, result]) => key.startsWith(prefix) && summarizeMatch(result).started,
  );
}

/** True when any match of the tournament has something entered (sets or a walkover). */
export function anyResults(results: Results): boolean {
  return Object.values(results).some((result) => summarizeMatch(result).started);
}

/** Where a player currently is: group index and position (0-based), or null. */
export function locatePlayer<P extends Participant>(
  groups: Group<P>[],
  player: P,
): { groupIndex: number; position: number } | null {
  for (const [groupIndex, group] of groups.entries()) {
    const position = group.players.indexOf(player);
    if (position !== -1) return { groupIndex, position };
  }
  return null;
}

/**
 * Sets the players of one group by hand (3-6 players). A player taken from another group
 * is swapped: their old spot is filled, in order, by a player leaving this group; if no
 * one is leaving, that other group just loses the player. Players leaving with no spot to
 * fill end up without a group. Nobody is ever duplicated.
 * Returns the new groups and the indexes of every group touched.
 */
export function replaceGroupPlayers<P extends Participant>(
  groups: Group<P>[],
  groupIndex: number,
  players: P[],
): { groups: Group<P>[]; touched: number[] } {
  const next = groups.map((group): Group<P> => ({ ...group, players: [...group.players] }));
  const target = next[groupIndex];
  const leaving = target.players.filter((player) => !players.includes(player));
  const touched = new Set([groupIndex]);
  for (const player of players) {
    if (target.players.includes(player)) continue;
    const origin = locatePlayer(next, player);
    if (!origin) continue; // came from "sin grupo"
    const originPlayers = next[origin.groupIndex].players;
    const replacement = leaving.shift();
    if (replacement) originPlayers[origin.position] = replacement;
    else originPlayers.splice(origin.position, 1);
    touched.add(origin.groupIndex);
  }
  target.players = players;
  // Their players changed: a tie order drawn by hand no longer applies.
  for (const index of touched) delete next[index]?.tieOrder;
  return { groups: next, touched: [...touched] };
}

/**
 * Adds a group by hand, at the end (named after the last one), with these players (3-6):
 * each is taken out of their group, if they had one. The groups that lose players must keep
 * at least MIN_GROUP_SIZE; returns their indexes (their matches changed) or, if one would be
 * left too small, its name and the players it would keep.
 */
export function addGroup<P extends Participant>(
  groups: Group<P>[],
  players: P[],
): { groups: Group<P>[]; touched: number[] } | { tooSmall: { name: string; size: number } } {
  const next = groups.map((group): Group<P> => ({ ...group, players: [...group.players] }));
  const touched = new Set<number>();
  for (const player of players) {
    const origin = locatePlayer(next, player);
    if (!origin) continue; // came from "sin grupo"
    next[origin.groupIndex].players.splice(origin.position, 1);
    touched.add(origin.groupIndex);
  }
  for (const index of touched) {
    const group = next[index];
    if (group.players.length < MIN_GROUP_SIZE) {
      return { tooSmall: { name: group.name, size: group.players.length } };
    }
    // Their players changed: a tie order drawn by hand no longer applies.
    delete group.tieOrder;
  }
  next.push({ name: String(next.length + 1), players });
  return { groups: next, touched: [...touched] };
}

/** Number of finished matches in a group. */
export function countFinished(
  group: Group<Participant>,
  groupIndex: number,
  results: Results,
  rules: GroupRules = DEFAULT_RULES,
): number {
  return pairingsFor(group.players.length).filter(
    (_, matchIndex) => summarizeMatch(results[matchKey(groupIndex, matchIndex)], rules).finished,
  ).length;
}

/** Total matches of a group (depends on its size). */
export function matchCount(group: Group<Participant>): number {
  return pairingsFor(group.players.length).length;
}

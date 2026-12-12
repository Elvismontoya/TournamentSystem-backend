// Successive group rounds («Grupos sucesivos», Individual only): the 1st and 2nd of every
// group of a round play the next round, in new groups, until a single final group decides the
// podium. Pure functions: no UI, no database, no HTTP.
//
// - Round 1 is the usual group draw (drawGroups). A round with a single group is the final.
// - Once every group of a round is decided, its 1st and 2nd places go on: with 4 or fewer of
//   them, they play the final group; with more, another round of groups of the tournament's
//   group size (at least two groups).
// - The next round is drawn as a snake: every 1st by ranking, then every 2nd by ranking.
//   Two players of the same previous group never meet again in a group; delegations are
//   kept apart within each row of the snake when it can be done (as in the 1st round's draw).
// - Every round is played in full: matches of earlier rounds don't carry over.
// - Final ranking: the final group's places (its 3rd and 4th share 3rd place: two bronzes),
//   then the players knocked out in each round, latest first, sharing a span («5.º-10.º»)
//   and listed by their place in their group.

import {
  computeGroupTable,
  getQualifiers,
  groupCountFor,
  groupSizes,
  type Group,
  type GroupRules,
  type Results,
} from './groupStage.ts';
import { sameDelegation, sortByRanking, type Participant } from './players.ts';
import type { RankingEntry } from './ranking.ts';

/** Places of every group that play the next round: the 1st and the 2nd. */
export const ROUND_QUALIFIERS = 2;

/** With this many qualifiers or fewer, the next round is a single final group. */
export const FINAL_GROUP_MAX = 4;

/** One round of groups: its groups and its results (keyed by matchKey, within the round). */
export interface GroupRound<P extends Participant = Participant> {
  groups: Group<P>[];
  results: Results;
}

/** A player who goes on to the next round: where they came from and their place there. */
export interface RoundQualifier<P extends Participant = Participant> {
  player: P;
  /** Index of their group in the round just played. */
  groupIndex: number;
  /** 1 or 2. */
  place: number;
}

/**
 * A round as a competition keeps it: every round's groups go one after another in one list
 * (each with its `round`), and its results are keyed by the group's place in that list. So a
 * group keeps its number, and its matches their keys, when later rounds are drawn.
 */
export interface StoredRound<P extends Participant = Participant> extends GroupRound<P> {
  /** 1, 2… */
  number: number;
  /** Index in the competition's list of its first group. */
  first: number;
}

/** The round a group belongs to (1 when not set: the draw's). */
export const roundOf = (group: Group<Participant>): number => group.round ?? 1;

/**
 * A competition's groups (every round, in order) split by round, each with its results keyed
 * within the round (as the rules here use them).
 */
export function splitRounds<P extends Participant>(
  groups: Group<P>[],
  results: Results,
): StoredRound<P>[] {
  const rounds: StoredRound<P>[] = [];
  groups.forEach((group, index) => {
    const number = roundOf(group);
    let round = rounds.at(-1);
    if (round?.number !== number) {
      round = { number, first: index, groups: [], results: {} };
      rounds.push(round);
    }
    round.groups.push(group);
  });
  for (const round of rounds) {
    round.groups.forEach((_, local) => {
      const prefix = `${String(round.first + local)}-`;
      for (const [key, result] of Object.entries(results)) {
        if (key.startsWith(prefix))
          round.results[`${String(local)}-${key.slice(prefix.length)}`] = result;
      }
    });
  }
  return rounds;
}

/** The stored round a group of the competition's list belongs to. */
export function storedRoundAt<P extends Participant>(
  rounds: StoredRound<P>[],
  groupIndex: number,
): StoredRound<P> | undefined {
  return rounds.find(
    (round) => groupIndex >= round.first && groupIndex < round.first + round.groups.length,
  );
}

/** A round with a single group is the final group. */
export function isFinalRound(round: GroupRound): boolean {
  return round.groups.length === 1;
}

/**
 * Groups of the round after one with `qualifiers` players going on: a single final group with
 * 4 or fewer, otherwise as many as the group size asks for, never fewer than two (one group
 * would be the final group with more than 4).
 */
export function nextRoundGroupCount(qualifiers: number, groupSize: number): number {
  if (qualifiers <= FINAL_GROUP_MAX) return 1;
  return Math.max(2, groupCountFor(qualifiers, groupSize));
}

/**
 * The 1st and 2nd of every group of a round, group by group, or null while any of them isn't
 * decided (a group unfinished, or an unresolved tie across 2nd place). Null too for the final
 * round: nobody goes on from it.
 */
export function roundQualifiers<P extends Participant>(
  round: GroupRound<P>,
  rules: GroupRules,
): RoundQualifier<P>[] | null {
  if (isFinalRound(round)) return null;
  const qualifiers: RoundQualifier<P>[] = [];
  for (const [groupIndex, group] of round.groups.entries()) {
    const rows = getQualifiers(group, groupIndex, round.results, ROUND_QUALIFIERS, rules);
    for (const [index, row] of rows.entries()) {
      if (row === null) return null;
      qualifiers.push({ player: row.player, groupIndex, place: index + 1 });
    }
  }
  return qualifiers;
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
 * The groups of the next round, as a snake: every 1st by ranking, then every 2nd by ranking
 * (players with the same ranking, or none, in random order), dealt one row after another,
 * forward and back (group sizes as groupSizes: the last groups get one more).
 * Within each row a player can trade places so that no group gets two players of the same
 * previous group (never allowed) or, when it can be avoided, of the same delegation. The
 * first row never moves. If a clash of previous groups is still left, players of the same
 * place trade groups until there is none.
 */
export function drawNextRound<P extends Participant>(
  qualifiers: RoundQualifier<P>[],
  groupCount: number,
  random: () => number = Math.random,
): Group<P>[] {
  const origin = new Map(qualifiers.map((qualifier) => [qualifier.player, qualifier]));
  const byPlace = (place: number) =>
    sortByRanking(
      shuffle(
        qualifiers.filter((qualifier) => qualifier.place === place).map(({ player }) => player),
        random,
      ),
    );
  const order = [...byPlace(1), ...byPlace(2)];
  const groups: Group<P>[] = Array.from({ length: groupCount }, (_, index) => ({
    name: String(index + 1),
    players: [],
  }));
  const capacity = groupSizes(order.length, groupCount);
  const sameOrigin = (a: P, b: P) => origin.get(a)?.groupIndex === origin.get(b)?.groupIndex;

  let next = 0;
  for (let row = 0; next < order.length; row++) {
    const indexes = Array.from({ length: groupCount }, (_, index) => index);
    if (row % 2 === 1) indexes.reverse(); // odd rows come back N → 1
    const slots = indexes.filter((index) => row < (capacity[index] ?? 0));
    const rowPlayers = order.slice(next, next + slots.length);
    next += slots.length;
    const placed = row === 0 ? rowPlayers : assignRow(groups, slots, rowPlayers, sameOrigin);
    slots.forEach((index, at) => {
      const player = placed.at(at);
      if (player) groups[index]?.players.push(player);
    });
  }
  separateOrigins(groups, (player) => origin.get(player)?.place ?? 0, sameOrigin);
  return groups;
}

/**
 * Who goes to each slot of a snake row: each player prefers their own slot (the snake's),
 * then the nearest ones. First as a maximum matching where nobody meets someone of their
 * previous group nor of their delegation; whoever is left is then placed only avoiding their
 * previous group (moving others if needed); anyone still left takes the free slots in order.
 */
function assignRow<P extends Participant>(
  groups: Group<P>[],
  slots: number[],
  players: P[],
  sameOrigin: (a: P, b: P) => boolean,
): P[] {
  const membersAt = (slot: number) => groups.at(slots[slot] ?? -1)?.players ?? [];
  const noOrigin = (player: P, slot: number) =>
    !membersAt(slot).some((member) => sameOrigin(member, player));
  const noDelegation = (player: P, slot: number) =>
    !membersAt(slot).some((member) => sameDelegation(member, player));
  const preferences = players.map((_, own) =>
    slots.map((_, slot) => slot).sort((a, b) => Math.abs(a - own) - Math.abs(b - own)),
  );
  const owner: (number | undefined)[] = slots.map(() => undefined);
  const tryPlace = (
    player: number,
    seen: boolean[],
    fits: (player: P, slot: number) => boolean,
  ): boolean => {
    for (const slot of preferences[player] ?? []) {
      const who = players.at(player);
      if (seen[slot] || !who || !fits(who, slot)) continue;
      seen[slot] = true;
      const current = owner[slot];
      if (current === undefined || tryPlace(current, seen, fits)) {
        owner[slot] = player;
        return true;
      }
    }
    return false;
  };
  const strict = (player: P, slot: number) => noOrigin(player, slot) && noDelegation(player, slot);
  const left = players
    .map((_, index) => index)
    .filter((index) => !tryPlace(index, [], strict))
    .filter((index) => !tryPlace(index, [], noOrigin));
  return slots
    .map((_, slot) => {
      const index = owner[slot] ?? left.shift();
      return index === undefined ? undefined : players[index];
    })
    .filter((player): player is P => player !== undefined);
}

/** Pairs of players of the same previous group inside a group. */
function originClashes<P extends Participant>(
  group: Group<P>,
  sameOrigin: (a: P, b: P) => boolean,
): number {
  let count = 0;
  group.players.forEach((a, index) => {
    for (const b of group.players.slice(index + 1)) if (sameOrigin(a, b)) count++;
  });
  return count;
}

/**
 * Swaps two players of the same place (two 2nds, or two 1sts) between groups whenever that
 * leaves fewer pairs of the same previous group, until none is left or no swap helps.
 */
function separateOrigins<P extends Participant>(
  groups: Group<P>[],
  placeOf: (player: P) => number,
  sameOrigin: (a: P, b: P) => boolean,
): void {
  let improved = true;
  while (improved) {
    improved = false;
    search: for (const first of groups) {
      if (originClashes(first, sameOrigin) === 0) continue;
      for (const [i, a] of first.players.entries()) {
        for (const second of groups) {
          if (second === first) continue;
          for (const [j, b] of second.players.entries()) {
            if (placeOf(a) !== placeOf(b)) continue;
            const before = originClashes(first, sameOrigin) + originClashes(second, sameOrigin);
            first.players[i] = b;
            second.players[j] = a;
            if (originClashes(first, sameOrigin) + originClashes(second, sameOrigin) < before) {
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

/** "1.ª ronda", "2.ª ronda"… */
export function groupRoundName(roundIndex: number): string {
  return `${String(roundIndex + 1)}.ª ronda`;
}

/**
 * Final ranking of a competition played by successive group rounds, or null while its final
 * group isn't decided (the last round isn't a single group, a match is missing, or a tie is
 * unresolved).
 * - Final group: 1st champion, 2nd runner-up, 3rd and 4th share 3rd place (two bronzes), then
 *   5th, 6th… one by one.
 * - Then the players knocked out in each round, from the last round before the final back to
 *   the 1st: everyone knocked out in the same round shares a span («5.º-10.º»: `position` 5,
 *   `until` 10), listed by their place in their group (every 3rd, then every 4th…), in group
 *   order among the same place.
 */
export function groupRoundsRanking<P extends Participant>(
  rounds: GroupRound<P>[],
  rules: GroupRules,
): RankingEntry[] | null {
  const last = rounds.at(-1);
  const final = last?.groups.at(0);
  if (!last || !final || !isFinalRound(last)) return null;
  const finalTable = computeGroupTable(final, 0, last.results, rules);
  const finished = finalTable.rows.every((row) => row.played === final.players.length - 1);
  if (!finished || finalTable.rows.some((row) => row.tieUnresolved)) return null;

  const entries: RankingEntry[] = finalTable.rows
    .toSorted((a, b) => a.position - b.position)
    .map(({ player, position }) => {
      if (position === 1) return { position: 1, player, reached: 'Campeón' };
      if (position === 2) return { position: 2, player, reached: 'Subcampeón' };
      if (position <= 4) return { position: 3, player, reached: 'Tercer puesto' };
      return { position, player, reached: `Grupo final (${String(position)}.º)` };
    });

  for (let roundIndex = rounds.length - 2; roundIndex >= 0; roundIndex--) {
    const round = rounds[roundIndex];
    const goingOn = new Set(
      rounds[roundIndex + 1]?.groups.flatMap((group) => group.players.map(({ id }) => id)),
    );
    const out = round.groups
      .flatMap((group, groupIndex) =>
        computeGroupTable(group, groupIndex, round.results, rules)
          .rows.filter((row) => !goingOn.has(row.player.id))
          .map((row) => ({ player: row.player, place: row.position, groupIndex })),
      )
      .sort((a, b) => a.place - b.place || a.groupIndex - b.groupIndex);
    const position = entries.length + 1;
    const until = position + out.length - 1;
    for (const { player, place } of out) {
      entries.push({
        position,
        ...(until > position ? { until } : {}),
        player,
        reached: `${groupRoundName(roundIndex)} (${String(place)}.º de grupo)`,
      });
    }
  }
  return entries;
}

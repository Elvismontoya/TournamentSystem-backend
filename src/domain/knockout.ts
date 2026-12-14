// Knockout rules: places group winners and runners-up in the main bracket (seed positions,
// runner-up in the opposite half, byes), checks hand-made draws, and plays the bracket out
// (each match winner advances to the next round). A competition without groups (doubles,
// mixed doubles) puts its participants in the bracket directly. Pure functions: no UI, no
// database, no HTTP.

import {
  summarizeMatch,
  type GroupRules,
  type MatchResult,
  type MatchSummary,
  type Results,
} from './groupStage.ts';
import { sameDelegation, sortByRanking, type Participant } from './players.ts';

/**
 * What occupies a bracket position: a group qualifier (1st or 2nd of a group), a participant
 * placed directly (a competition without groups: a pair, by its id) or a bye.
 */
export type BracketSlot =
  | { kind: 'qualifier'; place: 1 | 2; groupIndex: number }
  | { kind: 'entry'; id: string }
  | { kind: 'bye' };

export interface KnockoutDraw {
  /** Bracket size (power of 2): 8, 16, 32, 64… */
  size: number;
  /** slots[0] is position 1 (top of the bracket), slots[size - 1] the last position. */
  slots: BracketSlot[];
  /** Constraints that couldn't be met (shown to the organizer). */
  warnings: string[];
}

function shuffle<T>(items: T[], random: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]] as [T, T];
  }
  return result;
}

/** Smallest power of 2 that fits all entrants (minimum 2). */
export function bracketSize(entrants: number): number {
  let size = 2;
  while (size < entrants) size *= 2;
  return size;
}

/** Position (1-based) of the first-round opponent of a position (1-based): 1↔2, 3↔4… */
const opponentOf = (position: number) => (position % 2 === 1 ? position + 1 : position - 1);

/**
 * Positions (1-based) of seeds 1 to size/2 in a bracket of `size`, as the organizer's table:
 * 1 at the top, 2 at the bottom, 3 and 4 in the middle (above and below), then the quarter
 * boundaries, the eighth boundaries… in a fixed order. In 16: 1, 16, 8, 9, 4, 13, 5, 12.
 * Each bracket follows from the half-size one: every position p goes to 2p-1 (odd) or 2p
 * (even), and then each of those, moved 3 inwards (odd +3, even -3), gives the next seeds.
 */
function seedOrder(size: number): number[] {
  let order = [1];
  for (let half = 2; half < size; half *= 2) {
    const doubled = order.map((position) => (position % 2 === 1 ? 2 * position - 1 : 2 * position));
    order = [
      ...doubled,
      ...doubled.map((position) => (position % 2 === 1 ? position + 3 : position - 3)),
    ];
  }
  return order;
}

/**
 * Positions (1-based) of seeds 1..count in a bracket of `size`, fixed: the first half of the
 * seeds as seedOrder; the rest (only brackets of group winners alone can have more) each
 * facing the seed it would meet in the first round (seed 9 against 8 in 16, 16 against 1).
 * E.g. in 64: 3-4 → 32/33, 5-8 → 16/49/17/48.
 */
export function seedPositions(size: number, count: number): number[] {
  const order = seedOrder(size);
  return Array.from({ length: Math.min(count, size) }, (_, seed) =>
    seed < order.length ? (order[seed] ?? 1) : opponentOf(order[size - 1 - seed] ?? 1),
  );
}

/**
 * Positions (1-based) of `count` byes in a bracket of `size`, in the organizer's order: each
 * next to a seed, from seed 1 on (the 1st against seed 1, the 2nd against seed 2…). In 16:
 * 2, 15, 7, 10, 3, 14, 6. Two byes never face each other.
 */
export function byePositions(size: number, count: number): number[] {
  return seedOrder(size).slice(0, Math.max(0, count)).map(opponentOf);
}

/**
 * The byes of a draw whose seeds sit at `seedsAt` (seed 1 first): next to each seed, in order,
 * then next to the table's seed positions left without one. With the seeds at their table
 * positions, exactly byePositions; a seed moved for its delegation takes its bye along.
 */
function byesAgainst(size: number, seedsAt: number[], count: number): number[] {
  const taken = new Set(seedsAt);
  const targets = [...seedsAt, ...seedOrder(size).filter((position) => !taken.has(position))];
  return targets.slice(0, Math.max(0, count)).map(opponentOf);
}

/**
 * Round (0 = first) in which the players at two positions (0-based) would meet: 1 and 2 in
 * the first round, 1 and 4 in the second… 1 and the last position only in the final.
 */
const meetingRound = (a: number, b: number) => Math.floor(Math.log2(a ^ b));

/**
 * Positions (1-based, by seed) of `count` seeds: each at its table position (seedPositions),
 * except that the seeds of a tier (3-4, 5-8, 9-16…) trade places among the tier's positions
 * when one of them would otherwise be nearer a seed of its own delegation: each goes where it
 * meets a teammate as late as possible (those with more teammates already placed choose first),
 * the table's position when it makes no difference. So, if needed, seed 4 goes above and 3
 * below, to keep each away from the half (quarter…) of a teammate. Without teammates (or
 * unknown participants, `seedOf` null) it is the table. Beyond half the bracket (only group
 * winners alone), each seed faces the one the table pairs it with (9 against 8 in 16).
 */
function placeSeeds(
  size: number,
  count: number,
  seedOf: (seed: number) => Participant | null,
): number[] {
  const order = seedOrder(size);
  const positions: number[] = [];
  /** Placed seeds of the same delegation as a seed. */
  const teammates = (seed: number) => {
    const participant = seedOf(seed);
    if (!participant) return [];
    return positions.flatMap((position, other) => {
      const rival = seedOf(other);
      return rival && sameDelegation(participant, rival) ? [position] : [];
    });
  };
  /** How late a seed would meet a teammate from `position` (higher is better). */
  const separation = (seed: number, position: number) =>
    Math.min(size, ...teammates(seed).map((other) => meetingRound(position - 1, other - 1)));

  const seeded = Math.min(count, order.length);
  // Tiers: seed 1, seed 2, then 3-4, 5-8, 9-16…
  for (let start = 0; start < seeded; start += Math.max(1, start)) {
    const end = Math.min(start + Math.max(1, start), order.length);
    const free = order.slice(start, end);
    const seeds = Array.from(
      { length: Math.min(end, seeded) - start },
      (_, index) => start + index,
    );
    for (const seed of seeds.toSorted((a, b) => teammates(b).length - teammates(a).length)) {
      let best = 0;
      free.forEach((position, index) => {
        if (separation(seed, position) > separation(seed, free[best] ?? position)) best = index;
      });
      positions[seed] = free.splice(best, 1).at(0) ?? 1;
    }
  }
  for (let seed = seeded; seed < Math.min(count, size); seed++) {
    positions[seed] = opponentOf(positions[size - 1 - seed] ?? 1);
  }
  return positions;
}

type QualifierSlot = Extract<BracketSlot, { kind: 'qualifier' }>;
/** Who holds a qualifier slot, or null while the group isn't decided. */
export type SlotPlayer = (slot: QualifierSlot) => Participant | null;
/** The participant placed directly with this id, or null if it isn't in the competition. */
export type EntryOf = (id: string) => Participant | null;

/** Position (0-based) of the first-round opponent of `index`. */
const opponentIndex = (index: number) => (index % 2 === 0 ? index + 1 : index - 1);

/** The two slots are known players of the same delegation. */
function slotsClash(
  a: BracketSlot | null | undefined,
  b: BracketSlot | null | undefined,
  playerOf: SlotPlayer,
): boolean {
  if (a?.kind !== 'qualifier' || b?.kind !== 'qualifier') return false;
  const first = playerOf(a);
  const second = playerOf(b);
  return first !== null && second !== null && sameDelegation(first, second);
}

/** First-round matches between players of the same delegation. */
function firstRoundClashes(slots: (BracketSlot | null)[], playerOf: SlotPlayer): number {
  let count = 0;
  for (let index = 0; index < slots.length; index += 2) {
    if (slotsClash(slots[index], slots[index + 1], playerOf)) count++;
  }
  return count;
}

/**
 * Draws the main bracket for `groupCount` groups with `qualifiersPerGroup` (1 or 2) each:
 * group winners are the seeds by group number (winner of group 1 = seed 1), each at its
 * table position (seedPositions); each runner-up is drawn into the half OPPOSITE to its own
 * group winner, so they can only meet in the final. When the bracket isn't full, the byes go
 * next to the best seeds, in order (byePositions).
 * Players already known (`playerOf`, groups finished) are kept apart from their own
 * delegation: group winners of a tier trade positions if needed (placeSeeds), and runners-up
 * stay out of a first-round match with their delegation whenever the draw allows it.
 */
export function drawKnockout(
  groupCount: number,
  random: () => number = Math.random,
  playerOf: SlotPlayer = () => null,
  qualifiersPerGroup: 1 | 2 = 2,
): KnockoutDraw {
  const size = bracketSize(groupCount * qualifiersPerGroup);
  const slots = Array.from({ length: size }, (): BracketSlot | null => null);
  const half = (position: number) => (position <= size / 2 ? 0 : 1);

  const winnerPositions = placeSeeds(size, groupCount, (groupIndex) =>
    playerOf({ kind: 'qualifier', place: 1, groupIndex }),
  );
  winnerPositions.forEach((position, groupIndex) => {
    slots[position - 1] = { kind: 'qualifier', place: 1, groupIndex };
  });
  const byes = size - groupCount * qualifiersPerGroup;
  for (const position of byesAgainst(size, winnerPositions.slice(0, size / 2), byes)) {
    slots[position - 1] = { kind: 'bye' };
  }

  if (qualifiersPerGroup === 1) {
    // Only winners: every position is a winner's or a bye's.
    const filled = slots.map((slot): BracketSlot => slot ?? { kind: 'bye' });
    return { size, slots: filled, warnings: drawWarnings(filled) };
  }

  const freeInHalf = (target: 0 | 1) =>
    shuffle(
      slots.flatMap((slot, index) =>
        slot === null && half(index + 1) === target ? [index + 1] : [],
      ),
      random,
    );
  const free: [number[], number[]] = [freeInHalf(0), freeInHalf(1)];

  const groups = shuffle(
    Array.from({ length: groupCount }, (_, index) => index),
    random,
  );
  for (const groupIndex of groups) {
    const slot: QualifierSlot = { kind: 'qualifier', place: 2, groupIndex };
    const winnerHalf = half(winnerPositions[groupIndex] ?? 1);
    const target = winnerHalf === 0 ? 1 : 0;
    const options = free[target].length > 0 ? free[target] : free[winnerHalf];
    // The first free position (they are shuffled) not facing their own delegation.
    const pick = options.findIndex(
      (position) => !slotsClash(slot, slots[opponentIndex(position - 1)], playerOf),
    );
    const position = options.splice(pick === -1 ? options.length - 1 : pick, 1).at(0);
    if (position === undefined) continue;
    slots[position - 1] = slot;
  }
  separateDelegations(slots, half, playerOf);

  const filled = slots.map((slot): BracketSlot => slot ?? { kind: 'bye' });
  return { size, slots: filled, warnings: drawWarnings(filled) };
}

/**
 * Seeds of a bracket without groups: a quarter of the bracket (4 in 16, 8 in 32, 16 in 64), at
 * least 2, never more than the participants.
 */
export function seedCountFor(participants: number): number {
  return Math.min(participants, Math.max(2, bracketSize(participants) / 4));
}

/**
 * Draws a bracket without groups (doubles, mixed doubles): the participants go straight into
 * it. With `seeded`, the best by ranking (a pair's is the sum of both) are the seeds, each at
 * its table position (1 at the top, 2 at the bottom, 3 and 4 in the middle…), traded within
 * its tier only to keep away from its delegation (placeSeeds). The byes go next to the seeds
 * in order, then to the table's next positions (byePositions), so nobody plays a bye against
 * a bye. The rest are drawn into the free positions, each where it would meet its own
 * delegation (any of a pair's two) as late as possible.
 */
export function drawDirectKnockout(
  participants: Participant[],
  random: () => number = Math.random,
  seeded = true,
): KnockoutDraw {
  const size = bracketSize(participants.length);
  const order = seeded ? sortByRanking(participants) : shuffle(participants, random);
  const seedCount = seeded ? seedCountFor(participants.length) : 0;
  const slots = Array.from({ length: size }, (): BracketSlot | null => null);
  const holders = Array.from({ length: size }, (): Participant | null => null);
  const place = (participant: Participant, position: number) => {
    slots[position - 1] = { kind: 'entry', id: participant.id };
    holders[position - 1] = participant;
  };

  const seedAt = placeSeeds(size, seedCount, (seed) => order.at(seed) ?? null);
  seedAt.forEach((position, seed) => {
    const participant = order.at(seed);
    if (participant) place(participant, position);
  });
  for (const position of byesAgainst(size, seedAt, size - participants.length)) {
    slots[position - 1] = { kind: 'bye' };
  }

  // The rest: the biggest delegations first (the hardest to keep apart), each in the free
  // position where it would meet its own delegation as late as possible.
  const rest = shuffle(order.slice(seedCount), random);
  const teamSize = (participant: Participant) =>
    order.filter((other) => sameDelegation(participant, other)).length;
  const free = shuffle(
    slots.flatMap((slot, index) => (slot === null ? [index + 1] : [])),
    random,
  );
  const separation = (participant: Participant, position: number) =>
    Math.min(
      size,
      ...holders.flatMap((holder, index) =>
        holder && sameDelegation(participant, holder) ? [meetingRound(position - 1, index)] : [],
      ),
    );
  for (const participant of rest.toSorted((a, b) => teamSize(b) - teamSize(a))) {
    let best = 0;
    free.forEach((position, index) => {
      if (separation(participant, position) > separation(participant, free[best] ?? position)) {
        best = index;
      }
    });
    const position = free.splice(best, 1).at(0);
    if (position !== undefined) place(participant, position);
  }

  const filled = slots.map((slot): BracketSlot => slot ?? { kind: 'bye' });
  return { size, slots: filled, warnings: drawWarnings(filled) };
}

/**
 * Swaps runner-ups that face their own delegation with another runner-up of the same half
 * (so each still sits opposite its group winner) whenever that leaves fewer such matches.
 * Each swap strictly lowers the count, so it always ends.
 */
function separateDelegations(
  slots: (BracketSlot | null)[],
  half: (position: number) => 0 | 1,
  playerOf: SlotPlayer,
): void {
  const runnersUp = slots.flatMap((slot, index) =>
    slot?.kind === 'qualifier' && slot.place === 2 ? [index] : [],
  );
  let improved = true;
  while (improved) {
    improved = false;
    search: for (const i of runnersUp) {
      if (!slotsClash(slots[i], slots[opponentIndex(i)], playerOf)) continue;
      for (const j of runnersUp) {
        if (i === j || half(i + 1) !== half(j + 1)) continue;
        const before = firstRoundClashes(slots, playerOf);
        [slots[i], slots[j]] = [slots[j] ?? null, slots[i] ?? null];
        if (firstRoundClashes(slots, playerOf) < before) {
          improved = true;
          break search;
        }
        [slots[i], slots[j]] = [slots[j] ?? null, slots[i] ?? null];
      }
    }
  }
}

/**
 * Seeds 1 and 2 are fixed: the winner of group 1 at the top (position 1) and the winner of
 * group 2 at the bottom (last position). A hand-made draw can't move them nor put anyone else
 * there.
 */
export function isFixedSeedPosition(size: number, position: number): boolean {
  return position === 1 || position === size;
}

/** The slot of seed 1 or 2 (winner of group 1 or 2). */
export function isFixedSeedSlot(slot: BracketSlot): boolean {
  return slot.kind === 'qualifier' && slot.place === 1 && slot.groupIndex <= 1;
}

/**
 * Stable key for a slot: "1-0" = 1st of group 1, "2-3" = 2nd of group 4, "e:<id>" = a
 * participant placed directly, "bye".
 */
export function slotKey(slot: BracketSlot): string {
  if (slot.kind === 'bye') return 'bye';
  if (slot.kind === 'entry') return `e:${slot.id}`;
  return `${String(slot.place)}-${String(slot.groupIndex)}`;
}

/**
 * Rule checks for a (possibly hand-made) draw, as messages for the organizer.
 * Same-delegation matches aren't warned about: the draw avoids them when it can, and when
 * it can't, that's normal.
 */
export function drawWarnings(slots: BracketSlot[]): string[] {
  const size = slots.length;
  const positionOf = (place: 1 | 2, groupIndex: number) =>
    slots.findIndex(
      (slot) => slot.kind === 'qualifier' && slot.place === place && slot.groupIndex === groupIndex,
    ) + 1;
  const half = (position: number) => (position <= size / 2 ? 0 : 1);
  const groupCount = Math.max(
    0,
    ...slots.map((slot) => (slot.kind === 'qualifier' ? slot.groupIndex + 1 : 0)),
  );

  const warnings: string[] = [];
  for (let groupIndex = 0; groupIndex < groupCount; groupIndex++) {
    const winner = positionOf(1, groupIndex);
    const runnerUp = positionOf(2, groupIndex);
    if (winner && runnerUp && half(winner) === half(runnerUp)) {
      warnings.push(
        `El 1.º y el 2.º del grupo ${String(groupIndex + 1)} están en la misma mitad (posiciones ${String(winner)} y ${String(runnerUp)}): podrían cruzarse antes de la final.`,
      );
    }
  }
  for (let index = 0; index < size; index += 2) {
    if (slots[index]?.kind === 'bye' && slots[index + 1]?.kind === 'bye') {
      warnings.push(
        `Las posiciones ${String(index + 1)} y ${String(index + 2)} son ambas bye: ese cruce queda vacío.`,
      );
    }
  }
  return warnings;
}

/**
 * Puts `slot` at `position` (1-based) by swapping it with wherever it currently is,
 * so every qualifier stays in the bracket exactly once.
 */
export function moveSlot(draw: KnockoutDraw, position: number, slot: BracketSlot): KnockoutDraw {
  const target = position - 1;
  const key = slotKey(slot);
  const from = draw.slots.findIndex(
    (candidate, index) => index !== target && slotKey(candidate) === key,
  );
  if (from === -1 || slotKey(draw.slots[target] ?? slot) === key) return draw;

  const slots = [...draw.slots];
  [slots[from], slots[target]] = [slots[target], slots[from]] as [BracketSlot, BracketSlot];
  return { ...draw, slots, warnings: drawWarnings(slots) };
}

/* ---------- Playing the bracket ---------- */

/** Who occupies one side of a knockout match ("player": a player or, in doubles, a pair). */
export type Entrant =
  | { kind: 'player'; player: Participant }
  /** Empty position: the other side passes straight through. */
  | { kind: 'bye' }
  /** Not known yet (group not finished, or the previous match not played). */
  | { kind: 'pending' };

export interface KnockoutMatch {
  /** 0 = first round; the last round is the final. */
  round: number;
  /** Match number inside its round (0 = top). */
  index: number;
  entrants: [Entrant, Entrant];
  /** What was entered, if anything. */
  result: MatchResult | undefined;
  summary: MatchSummary;
  /** Both sides are players: the match can be played (results entered). */
  playable: boolean;
  /** Who goes on to the next round: the winner, the side facing a bye, or pending. */
  advances: Entrant;
}

/** Results of knockout matches are keyed "round-index" (e.g. "0-3", "2-0"). */
export function knockoutMatchKey(round: number, index: number): string {
  return `${String(round)}-${String(index)}`;
}

/** Where the winner of (round, index) plays next: match and side, or null after the final. */
export function nextMatchOf(
  size: number,
  round: number,
  index: number,
): { round: number; index: number; side: 0 | 1 } | null {
  if (size / 2 ** (round + 1) <= 1) return null;
  return { round: round + 1, index: Math.floor(index / 2), side: index % 2 === 0 ? 0 : 1 };
}

function advancing(a: Entrant, b: Entrant, summary: MatchSummary): Entrant {
  if (a.kind === 'bye') return b;
  if (b.kind === 'bye') return a;
  if (a.kind === 'player' && b.kind === 'player' && summary.finished) {
    return summary.winner === 0 ? a : b;
  }
  return { kind: 'pending' };
}

/** Who lost a match: the beaten player, a bye (nobody lost: there was no match) or pending. */
export function losing(match: KnockoutMatch): Entrant {
  const [a, b] = match.entrants;
  if (a.kind === 'bye' || b.kind === 'bye') return { kind: 'bye' };
  if (a.kind === 'player' && b.kind === 'player' && match.summary.finished) {
    return match.summary.winner === 0 ? b : a;
  }
  return { kind: 'pending' };
}

function playMatch(
  round: number,
  index: number,
  a: Entrant,
  b: Entrant,
  results: Results,
  rules: GroupRules,
): KnockoutMatch {
  const playable = a.kind === 'player' && b.kind === 'player';
  const result = results[knockoutMatchKey(round, index)];
  // A result only counts while both players are known.
  const summary = summarizeMatch(playable ? result : undefined, rules);
  return {
    round,
    index,
    entrants: [a, b],
    result,
    summary,
    playable,
    advances: advancing(a, b, summary),
  };
}

export interface PlayedKnockout {
  /** Every round's matches; the last round holds the final. */
  rounds: KnockoutMatch[][];
  champion: Participant | null;
  /**
   * Match for 3rd place between the semifinal losers (null if it isn't played: then both
   * share 3rd place). It lives in the final's round as match 1, so its result key is
   * "lastRound-1" and it is entered like any other knockout match.
   */
  thirdPlace: KnockoutMatch | null;
}

/**
 * Plays the bracket out round by round: first-round sides come from the draw (`playerOf`
 * resolves each qualifier slot, null while the group isn't decided; `entryOf` each participant
 * placed directly); in later rounds each side is whoever advanced from the two matches feeding
 * it. With `thirdPlaceMatch`, the semifinal losers play for 3rd place.
 */
export function playKnockout(
  draw: KnockoutDraw,
  playerOf: SlotPlayer,
  results: Results,
  rules: GroupRules,
  thirdPlaceMatch = false,
  entryOf: EntryOf = () => null,
): PlayedKnockout {
  let current: Entrant[] = draw.slots.map((slot): Entrant => {
    if (slot.kind === 'bye') return { kind: 'bye' };
    const player = slot.kind === 'entry' ? entryOf(slot.id) : playerOf(slot);
    return player ? { kind: 'player', player } : { kind: 'pending' };
  });

  const rounds: KnockoutMatch[][] = [];
  for (let round = 0; current.length > 1; round++) {
    const matches: KnockoutMatch[] = [];
    for (let index = 0; index < current.length / 2; index++) {
      const a = current[index * 2] ?? { kind: 'pending' };
      const b = current[index * 2 + 1] ?? { kind: 'pending' };
      matches.push(playMatch(round, index, a, b, results, rules));
    }
    rounds.push(matches);
    current = matches.map((match) => match.advances);
  }

  const semifinals = rounds.at(-2);
  let thirdPlace: KnockoutMatch | null = null;
  if (thirdPlaceMatch && semifinals) {
    const losers = semifinals.map(losing);
    thirdPlace = playMatch(
      rounds.length - 1,
      1,
      losers.at(0) ?? { kind: 'pending' },
      losers.at(1) ?? { kind: 'pending' },
      results,
      rules,
    );
  }

  const last = current.at(0);
  return { rounds, champion: last?.kind === 'player' ? last.player : null, thirdPlace };
}

/** Name of a round by the number of players in it. */
export function roundName(players: number): string {
  switch (players) {
    case 2:
      return 'Final';
    case 4:
      return 'Semifinal';
    case 8:
      return 'Cuartos de final';
    case 16:
      return 'Octavos de final';
    default:
      return `Ronda de ${String(players)}`;
  }
}

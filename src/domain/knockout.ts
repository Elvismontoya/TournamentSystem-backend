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

/**
 * Positions (1-based) for seeds 1..count in a bracket of `size`:
 * seed 1 → top (1), seed 2 → bottom (size), seeds 3-4 → the middle (size/2, size/2+1),
 * seeds 5-8 → quarter boundaries, seeds 9-16 → eighth boundaries… Each tier is drawn at random.
 * E.g. in a 64 draw: 3-4 → 32/33, 5-8 → 16/17/48/49, 9-16 → 8/9/24/25/40/41/56/57.
 */
export function seedPositions(size: number, count: number, random = Math.random): number[] {
  const positions: number[] = [];
  for (const tier of seedTiers(size)) {
    if (positions.length >= count) break;
    positions.push(...shuffle(tier, random).slice(0, count - positions.length));
  }
  return positions;
}

/**
 * The seed positions (1-based) of a bracket of `size`, tier by tier: [1], [size], then the
 * middle (size/2, size/2+1), the quarter boundaries, the eighth boundaries…
 */
function seedTiers(size: number): number[][] {
  const tiers = size >= 2 ? [[1], [size]] : [[1]];
  for (let tier = 2; size / tier >= 2; tier *= 2) {
    const step = size / tier;
    const positions: number[] = [];
    for (let i = 0; i < tier / 2; i++) positions.push((2 * i + 1) * step, (2 * i + 1) * step + 1);
    tiers.push(positions);
  }
  return tiers;
}

/**
 * Round (0 = first) in which the players at two positions (0-based) would meet: 1 and 2 in
 * the first round, 1 and 4 in the second… 1 and the last position only in the final.
 */
const meetingRound = (a: number, b: number) => Math.floor(Math.log2(a ^ b));

type QualifierSlot = Extract<BracketSlot, { kind: 'qualifier' }>;
/** Who holds a qualifier slot, or null while the group isn't decided. */
export type SlotPlayer = (slot: QualifierSlot) => Participant | null;
/** The participant placed directly with this id, or null if it isn't in the competition. */
export type EntryOf = (id: string) => Participant | null;

/**
 * Positions (1-based, by seed) of `count` seeds: seed 1 at the top, seed 2 at the bottom, and
 * each next tier (seeds 3-4, 5-8, 9-16…) drawn into its seed positions. Seeds of the same
 * delegation are kept as far apart as the tiers allow: each goes where it would meet a
 * teammate (another seed of its delegation) as late as possible, so seeds 3 and 4 go to the
 * half without their teammate of seed 1 or 2, the next tier to another quarter… Without
 * teammates (or unknown participants, `seedOf` null) the draw is random.
 */
function placeSeeds(
  size: number,
  count: number,
  random: () => number,
  seedOf: (seed: number) => Participant | null,
): number[] {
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

  let next = 0;
  for (const tier of seedTiers(size)) {
    if (next >= count) break;
    const seeds = Array.from(
      { length: Math.min(tier.length, count - next) },
      (_, index) => next + index,
    );
    next += seeds.length;
    const free = shuffle(tier, random);
    // Those with more teammates already placed choose first.
    const order = seeds.toSorted((a, b) => teammates(b).length - teammates(a).length);
    for (const seed of order) {
      let best = 0;
      free.forEach((position, index) => {
        if (separation(seed, position) > separation(seed, free[best] ?? position)) {
          best = index;
        }
      });
      positions[seed] = free.splice(best, 1).at(0) ?? 1;
    }
  }
  return positions;
}

/** The group winners are the seeds, by group number (winner of group 1 = seed 1). */
function placeGroupWinners(
  size: number,
  groupCount: number,
  random: () => number,
  playerOf: SlotPlayer,
): number[] {
  return placeSeeds(size, groupCount, random, (groupIndex) =>
    playerOf({ kind: 'qualifier', place: 1, groupIndex }),
  );
}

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
 * group winners are seeded by group number (winner of group 1 = seed 1); each runner-up is
 * drawn into the half OPPOSITE to its own group winner, so they can only meet in the final.
 * When the bracket isn't full, the best seeds get byes.
 * Players already known (`playerOf`, groups finished) are kept apart from their own
 * delegation: group winners as far apart as their seed positions allow (different half,
 * different quarter…), and runners-up out of a first-round match with their delegation
 * whenever the draw allows it.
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

  const winnerPositions = placeGroupWinners(size, groupCount, random, playerOf);
  winnerPositions.forEach((position, groupIndex) => {
    slots[position - 1] = { kind: 'qualifier', place: 1, groupIndex };
  });

  if (qualifiersPerGroup === 1) {
    // Only winners: the empty positions (where the missing seeds would go) are byes.
    const filled = slots.map((slot): BracketSlot => slot ?? { kind: 'bye' });
    return { size, slots: filled, warnings: drawWarnings(filled) };
  }

  // Byes go against the best seeds.
  const byes = size - groupCount * 2;
  for (const position of winnerPositions.slice(0, byes)) {
    const opponent = position % 2 === 1 ? position + 1 : position - 1;
    slots[opponent - 1] = { kind: 'bye' };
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
 * it. With `seeded`, the best by ranking (a pair's is the sum of both) are the seeds: 1 at the
 * top, 2 at the bottom, 3-4 drawn into the middle, 5-8 into the quarter boundaries…, kept apart
 * from their delegation as the tiers allow. The byes go against the seeds in order (then
 * spread over the next seed positions), so nobody plays a bye against a bye. The rest are
 * drawn into the free positions, each where it would meet its own delegation (any of a pair's
 * two) as late as possible.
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

  const seedAt = placeSeeds(size, seedCount, random, (seed) => order.at(seed) ?? null);
  seedAt.forEach((position, seed) => {
    const participant = order.at(seed);
    if (participant) place(participant, position);
  });

  // Byes: against the seeds in order, then against the next seed positions (each tier drawn).
  // A position given a bye opponent is kept for a participant.
  const kept = new Set(seedAt);
  const targets = [
    ...seedAt,
    ...seedTiers(size)
      .flatMap((tier) => shuffle(tier, random))
      .filter((position) => !kept.has(position)),
  ];
  let byes = size - participants.length;
  for (const position of targets) {
    if (byes === 0) break;
    const opponent = opponentIndex(position - 1);
    if (slots[position - 1]?.kind === 'bye' || slots[opponent] !== null || kept.has(opponent + 1)) {
      continue;
    }
    slots[opponent] = { kind: 'bye' };
    kept.add(position);
    byes--;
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

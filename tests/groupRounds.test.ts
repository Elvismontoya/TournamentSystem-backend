// Successive group rounds («Grupos sucesivos») tests. Run with: npm test

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  drawNextRound,
  groupRoundsRanking,
  isFinalRound,
  nextRoundGroupCount,
  roundQualifiers,
  type GroupRound,
  type RoundQualifier,
} from '../src/domain/groupRounds.ts';
import {
  DEFAULT_RULES,
  drawGroups,
  matchKey,
  pairingsFor,
  type Group,
  type Results,
  type SetScore,
} from '../src/domain/groupStage.ts';
import { INDIVIDUAL_ONLY, type Participant, type Player } from '../src/domain/players.ts';

const player = (bib: number, ranking: number | null = null, delegation = '-'): Player => ({
  id: `p${String(bib)}`,
  bib,
  name: `Jugador ${String(bib)}`,
  delegation,
  delegationCode: null,
  ranking,
  gender: 'M',
  category: null,
  modalities: { ...INDIVIDUAL_ONLY },
});

/** A random generator that always gives the same numbers for the same seed. */
function seeded(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WIN: SetScore[] = [
  [11, 5],
  [11, 5],
  [11, 5],
];
const LOSS: SetScore[] = [
  [5, 11],
  [5, 11],
  [5, 11],
];

/** Plays every match of a group: the player with the higher bib always wins (3-0). */
function playGroup(group: Group, groupIndex: number, results: Results): void {
  pairingsFor(group.players.length).forEach(([first, second], matchIndex) => {
    const home = group.players[first];
    const away = group.players[second];
    results[matchKey(groupIndex, matchIndex)] = { sets: home.bib > away.bib ? WIN : LOSS };
  });
}

/** A round with every match played (higher bib wins). */
function playedRound(groups: Group[]): GroupRound<Player> {
  const results: Results = {};
  groups.forEach((group, index) => {
    playGroup(group, index, results);
  });
  return { groups, results };
}

/** The bib of a ranking entry (a player, in Individual). */
const bibOf = (participant: Participant) => (participant as Player).bib;

const group = (name: string, bibs: number[]): Group => ({
  name,
  players: bibs.map((bib) => player(bib, bib)),
});

describe('grupos sucesivos: cuántos grupos tiene la ronda siguiente', () => {
  it('con 4 clasificados o menos, un solo grupo final', () => {
    assert.equal(nextRoundGroupCount(4, 4), 1);
    assert.equal(nextRoundGroupCount(2, 4), 1);
  });

  it('con más de 4, grupos del tamaño de la 1.ª ronda', () => {
    assert.equal(nextRoundGroupCount(10, 4), 3); // 3, 3, 4
    assert.equal(nextRoundGroupCount(20, 4), 5);
    assert.equal(nextRoundGroupCount(12, 3), 4);
  });

  it('nunca un solo grupo de más de 4: al menos dos grupos', () => {
    assert.equal(nextRoundGroupCount(6, 4), 2); // 3 y 3
    assert.equal(nextRoundGroupCount(6, 6), 2);
    assert.equal(nextRoundGroupCount(8, 6), 2);
  });

  it('una ronda de un solo grupo es la final', () => {
    assert.equal(isFinalRound({ groups: [group('1', [1, 2, 3])], results: {} }), true);
    assert.equal(
      isFinalRound({ groups: [group('1', [1, 2, 3]), group('2', [4, 5, 6])], results: {} }),
      false,
    );
  });
});

describe('grupos sucesivos: clasificados de una ronda', () => {
  it('el 1.º y el 2.º de cada grupo, grupo por grupo', () => {
    const round = playedRound([group('1', [1, 2, 3, 4]), group('2', [5, 6, 7, 8])]);
    const qualifiers = roundQualifiers(round, DEFAULT_RULES);
    assert.deepEqual(
      qualifiers?.map(({ player: { bib }, groupIndex, place }) => [bib, groupIndex, place]),
      [
        [4, 0, 1],
        [3, 0, 2],
        [8, 1, 1],
        [7, 1, 2],
      ],
    );
  });

  it('nada mientras falte un partido de algún grupo', () => {
    const round = playedRound([group('1', [1, 2, 3, 4]), group('2', [5, 6, 7, 8])]);
    round.results[matchKey(1, 5)] = undefined;
    assert.equal(roundQualifiers(round, DEFAULT_RULES), null);
  });

  it('nadie pasa del grupo final', () => {
    const round = playedRound([group('1', [1, 2, 3, 4])]);
    assert.equal(roundQualifiers(round, DEFAULT_RULES), null);
  });
});

/** Qualifiers of `groups` previous groups (1st: bib 100 + g, 2nd: bib 200 + g). */
function qualifiersOf(
  groups: number,
  delegationOf?: (bib: number) => string,
): RoundQualifier<Player>[] {
  return Array.from({ length: groups }, (_, groupIndex) => [
    {
      player: player(100 + groupIndex, 1000 - groupIndex, delegationOf?.(100 + groupIndex)),
      groupIndex,
      place: 1,
    },
    {
      player: player(200 + groupIndex, 500 - groupIndex, delegationOf?.(200 + groupIndex)),
      groupIndex,
      place: 2,
    },
  ]).flat();
}

const originOf = (bib: number) => bib % 100;

describe('grupos sucesivos: sorteo de la ronda siguiente', () => {
  it('serpentina: los 1.º por ranking encabezan los grupos, luego vuelven los demás', () => {
    // 6 grupos anteriores → 12 clasificados → 3 grupos de 4.
    const groups = drawNextRound(qualifiersOf(6), 3, seeded(1));
    assert.deepEqual(
      groups.map((item) => item.players.length),
      [4, 4, 4],
    );
    // Primera fila: los tres mejores 1.º, en orden (nunca se mueven).
    assert.deepEqual(
      groups.map((item) => item.players[0]?.bib),
      [100, 101, 102],
    );
    // Todos los clasificados, una sola vez.
    const bibs = groups.flatMap((item) => item.players.map(({ bib }) => bib)).sort();
    assert.deepEqual(
      bibs,
      qualifiersOf(6)
        .map(({ player: { bib } }) => bib)
        .sort(),
    );
  });

  it('nunca juntos dos del mismo grupo anterior', () => {
    for (const [previous, count] of [
      [3, 2],
      [4, 2],
      [5, 3],
      [6, 3],
      [7, 4],
      [10, 5],
      [16, 8],
    ] as const) {
      for (let seed = 1; seed <= 40; seed++) {
        const groups = drawNextRound(qualifiersOf(previous), count, seeded(seed));
        for (const item of groups) {
          const origins = item.players.map(({ bib }) => originOf(bib));
          assert.equal(
            new Set(origins).size,
            origins.length,
            `${String(previous)} grupos → ${String(count)}, semilla ${String(seed)}: ${origins.join(',')}`,
          );
        }
      }
    }
  });

  it('separa delegaciones dentro de la fila cuando se puede', () => {
    // 4 grupos anteriores → 8 clasificados → 2 grupos. El mejor 1.º (grupo 1) y el 4.º 1.º
    // son de ANT: en la segunda fila, al 4.º le toca el grupo 1 y cambia con el 3.º.
    const delegationOf = (bib: number) => (bib === 100 || bib === 103 ? 'ANT' : `D${String(bib)}`);
    for (let seed = 1; seed <= 20; seed++) {
      const groups = drawNextRound(qualifiersOf(4, delegationOf), 2, seeded(seed));
      const withAnt = groups.map(
        (item) => item.players.filter((member) => member.delegation === 'ANT').length,
      );
      assert.deepEqual(withAnt.toSorted(), [1, 1], `semilla ${String(seed)}`);
    }
  });

  it('empate de ranking: orden al azar, pero siempre igual con la misma semilla', () => {
    const tied = qualifiersOf(4).map((qualifier) => ({
      ...qualifier,
      player: { ...qualifier.player, ranking: null },
    }));
    const first = drawNextRound(tied, 2, seeded(7));
    const again = drawNextRound(tied, 2, seeded(7));
    assert.deepEqual(first, again);
  });
});

describe('grupos sucesivos: clasificación final', () => {
  /** 12 players: 3 groups of 4 → 6 go on → 2 groups of 3 → 4 go on → final group of 4. */
  function fullEvent() {
    const players = Array.from({ length: 12 }, (_, index) => player(index + 1, index + 1));
    const first = playedRound(drawGroups(players, 3, seeded(3)));
    const firstOn = roundQualifiers(first, DEFAULT_RULES);
    assert.ok(firstOn);
    const second = playedRound(
      drawNextRound(firstOn, nextRoundGroupCount(firstOn.length, 4), seeded(4)),
    );
    const secondOn = roundQualifiers(second, DEFAULT_RULES);
    assert.ok(secondOn);
    assert.equal(nextRoundGroupCount(secondOn.length, 4), 1);
    const final = playedRound(drawNextRound(secondOn, 1, seeded(5)));
    return { first, second, final };
  }

  it('grupo final con dos 3.º; los eliminados de cada ronda comparten tramo', () => {
    const { first, second, final } = fullEvent();
    const ranking = groupRoundsRanking([first, second, final], DEFAULT_RULES);
    assert.ok(ranking);
    assert.deepEqual(
      ranking.map(({ position, until, player, reached }) => [
        position,
        until,
        bibOf(player),
        reached,
      ]),
      [
        [1, undefined, 12, 'Campeón'],
        [2, undefined, 11, 'Subcampeón'],
        [3, undefined, 10, 'Tercer puesto'],
        [3, undefined, 9, 'Tercer puesto'],
        // 2.ª ronda: el 3.º de cada grupo, tramo 5.º-6.º.
        ...ranking
          .slice(4, 6)
          .map(({ player }) => [5, 6, bibOf(player), '2.ª ronda (3.º de grupo)']),
        // 1.ª ronda: los 3.º y luego los 4.º, tramo 7.º-12.º.
        ...ranking
          .slice(6, 9)
          .map(({ player }) => [7, 12, bibOf(player), '1.ª ronda (3.º de grupo)']),
        ...ranking
          .slice(9, 12)
          .map(({ player }) => [7, 12, bibOf(player), '1.ª ronda (4.º de grupo)']),
      ],
    );
    // Los de la 2.ª ronda son el 7 y el 8; los de la 1.ª, del 1 al 6.
    assert.deepEqual(
      ranking
        .slice(4, 6)
        .map(({ player }) => bibOf(player))
        .sort((a, b) => a - b),
      [7, 8],
    );
    assert.deepEqual(
      ranking
        .slice(6)
        .map(({ player }) => bibOf(player))
        .sort((a, b) => a - b),
      [1, 2, 3, 4, 5, 6],
    );
  });

  it('nada mientras falte un partido del grupo final', () => {
    const { first, second, final } = fullEvent();
    final.results[matchKey(0, 0)] = undefined;
    assert.equal(groupRoundsRanking([first, second, final], DEFAULT_RULES), null);
  });

  it('nada si la última ronda aún no es el grupo final', () => {
    const { first, second } = fullEvent();
    assert.equal(groupRoundsRanking([first, second], DEFAULT_RULES), null);
  });

  it('grupo final de 3: un solo 3.º', () => {
    const only = playedRound([group('1', [1, 2, 3])]);
    assert.deepEqual(
      groupRoundsRanking([only], DEFAULT_RULES)?.map(({ position, player }) => [
        position,
        bibOf(player),
      ]),
      [
        [1, 3],
        [2, 2],
        [3, 1],
      ],
    );
  });

  it('grupo final de 5 (categoría de un solo grupo): 3.º y 4.º comparten, el 5.º va solo', () => {
    const only = playedRound([group('1', [1, 2, 3, 4, 5])]);
    assert.deepEqual(
      groupRoundsRanking([only], DEFAULT_RULES)?.map(({ position, until, reached }) => [
        position,
        until,
        reached,
      ]),
      [
        [1, undefined, 'Campeón'],
        [2, undefined, 'Subcampeón'],
        [3, undefined, 'Tercer puesto'],
        [3, undefined, 'Tercer puesto'],
        [5, undefined, 'Grupo final (5.º)'],
      ],
    );
  });
});

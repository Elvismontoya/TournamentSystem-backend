// Tournament rules tests. Run with: npm run test:domain  (Node runs the .ts files directly)

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeGroupTable,
  delegationClashes,
  drawGroups,
  getQualifiers,
  groupCountFor,
  groupSizes,
  matchKey,
  pairingsFor,
  replaceGroupPlayers,
  setNotation,
  setWinner,
  summarizeMatch,
  type Group,
  type Results,
  type SetScore,
} from '../src/domain/groupStage.ts';
import {
  drawDirectKnockout,
  drawKnockout,
  knockoutMatchKey,
  moveSlot,
  nextMatchOf,
  playKnockout,
  byePositions,
  seedPositions,
  type BracketSlot,
  type KnockoutDraw,
} from '../src/domain/knockout.ts';
import { DEFAULT_RULES } from '../src/domain/groupStage.ts';
import { leaguesLookAlike } from '../src/domain/leagueNames.ts';
import { pairGenderProblem, pairsFromLabels, type LabeledPlayer } from '../src/domain/pairs.ts';
import { categoryName, readPlayerRows, textToRows } from '../src/domain/playerImport.ts';
import {
  delegationCodeConflict,
  delegationCodeOf,
  delegationsOf,
  INDIVIDUAL_ONLY,
  nextFreeBib,
  participantName,
  rankingOf,
  sameDelegation,
  sortByRanking,
  type Pair,
  type Player,
} from '../src/domain/players.ts';
import { finalRanking, type RankingEntry } from '../src/domain/ranking.ts';

const player = (bib: number, ranking: number | null = null): Player => ({
  id: `p${String(bib)}`,
  bib,
  name: `Jugador ${String(bib)}`,
  delegation: 'Club',
  delegationCode: null,
  ranking,
  gender: 'M',
  category: null,
  modalities: { ...INDIVIDUAL_ONLY },
});

/** Sets for a match the first player wins `home`-`away` (11-5 each set). */
function score(home: number, away: number): SetScore[] {
  const sets: SetScore[] = [];
  for (let i = 0; i < home; i++) sets.push([11, 5]);
  for (let i = 0; i < away; i++) sets.push([5, 11]);
  return sets;
}

describe('orden de partidos', () => {
  it('grupo de 4 sigue el orden del organizador: 1-3, 2-4, 1-2, 3-4, 1-4, 2-3', () => {
    assert.deepEqual(pairingsFor(4), [
      [0, 2],
      [1, 3],
      [0, 1],
      [2, 3],
      [0, 3],
      [1, 2],
    ]);
  });

  it('en grupos de 3 a 6 cada pareja juega exactamente una vez', () => {
    for (let size = 3; size <= 6; size++) {
      const keys = pairingsFor(size).map(([a, b]) => `${String(a)}-${String(b)}`);
      assert.equal(keys.length, (size * (size - 1)) / 2);
      assert.equal(new Set(keys).size, keys.length);
    }
  });
});

describe('cantidad y tamaño de grupos', () => {
  it('ningún grupo pasa del tamaño elegido', () => {
    assert.deepEqual(groupSizes(16, groupCountFor(16, 5)), [4, 4, 4, 4]);
    // Uneven: the groups with one more player are the last ones.
    assert.deepEqual(groupSizes(16, groupCountFor(16, 6)), [5, 5, 6]);
    assert.deepEqual(groupSizes(16, 5), [3, 3, 3, 3, 4]);
    assert.deepEqual(groupSizes(23, 7), [3, 3, 3, 3, 3, 4, 4]);
    for (let players = 9; players <= 64; players++) {
      for (let size = 3; size <= 6; size++) {
        const sizes = groupSizes(players, groupCountFor(players, size));
        assert.ok(
          Math.min(...sizes) >= 3,
          `${String(players)} jugadores, grupos de ${String(size)}`,
        );
        assert.ok(
          Math.max(...sizes) <= Math.max(size, 3) || Math.min(...sizes) === 3,
          `${String(players)} jugadores, grupos de ${String(size)}: ${sizes.join(',')}`,
        );
      }
    }
  });

  it('el sorteo pone a los mejores del ranking como jugador 1 de cada grupo', () => {
    const players = Array.from({ length: 16 }, (_, i) => player(i + 1, 2000 - i * 10));
    const groups = drawGroups(players, 4);
    assert.deepEqual(
      groups.map((group) => group.players[0].bib),
      [1, 2, 3, 4],
    );
    const all = groups.flatMap((group) => group.players.map((p) => p.bib));
    assert.equal(new Set(all).size, 16);
  });

  it('reparte en serpiente por ranking: 1→4, luego 4→1, luego 1→4…', () => {
    // Every player from a different club, so nothing moves for delegations.
    const players = Array.from({ length: 16 }, (_, i) => ({
      ...player(i + 1, 2000 - i * 10),
      delegation: `Club ${String(i + 1)}`,
    }));
    const groups = drawGroups(players, 4);
    assert.deepEqual(
      groups.map((group) => group.players.map((p) => p.bib)),
      [
        [1, 8, 9, 16],
        [2, 7, 10, 15],
        [3, 6, 11, 14],
        [4, 5, 12, 13],
      ],
    );
  });

  it('en serpiente, los de la misma liga cambian de grupo con otro de su misma fila', () => {
    // Snake would put Nr. 8 (Club 1) with Nr. 1 (Club 1) in group 1: it swaps within row 2.
    const players = Array.from({ length: 8 }, (_, i) => ({
      ...player(i + 1, 2000 - i * 10),
      delegation: i + 1 === 8 ? 'Club 1' : `Club ${String(i + 1)}`,
    }));
    const groups = drawGroups(players, 4);
    // Seeds stay; row 2 still holds Nr. 5-8 (one per group), with Nr. 8 away from Nr. 1.
    assert.deepEqual(
      groups.map((group) => group.players[0]?.bib),
      [1, 2, 3, 4],
    );
    assert.deepEqual(groups.map((group) => group.players[1]?.bib).toSorted(), [5, 6, 7, 8]);
    assert.ok(!groups[0]?.players.some((p) => p.bib === 8));
  });

  describe('delegaciones repartidas', () => {
    /** Repeatable "random" numbers, to try many draws. */
    const randomFrom = (seed: number) => {
      let state = seed;
      return () => {
        state = (state * 1103515245 + 12345) % 2147483648;
        return state / 2147483648;
      };
    };
    const withDelegation = (bib: number, delegation: string): Player => ({
      ...player(bib, 2000 - bib),
      delegation,
    });

    it('si se puede, ningún grupo repite delegación (con y sin cabezas de serie)', () => {
      // 4 delegations of 4 players, 4 groups: one of each delegation per group.
      const players = Array.from({ length: 16 }, (_, i) =>
        withDelegation(i + 1, ['Club A', 'Club B', 'Club C', 'Club D'][i % 4] ?? ''),
      );
      for (let seed = 1; seed <= 50; seed++) {
        for (const seeded of [true, false]) {
          const groups = drawGroups(players, 4, randomFrom(seed), seeded);
          assert.deepEqual(
            groups.map((group) => delegationClashes(group)),
            [[], [], [], []],
            `sorteo ${String(seed)}`,
          );
          if (seeded) {
            assert.deepEqual(
              groups.map((group) => group.players[0]?.bib),
              [1, 2, 3, 4],
            );
          }
        }
      }
    });

    it('si no se puede evitar, la delegación se repite lo menos posible', () => {
      // 5 of Club A in 4 groups: only one group gets two of them.
      const players = [
        ...Array.from({ length: 5 }, (_, i) => withDelegation(i + 1, 'Club A')),
        ...Array.from({ length: 7 }, (_, i) => withDelegation(i + 6, `Club ${String(i)}`)),
      ];
      for (let seed = 1; seed <= 50; seed++) {
        const groups = drawGroups(players, 4, randomFrom(seed));
        assert.equal(groups.flatMap((group) => delegationClashes(group)).length, 1);
        assert.deepEqual(
          groups.map((group) => group.players.length),
          [3, 3, 3, 3],
        );
      }
    });

    it('sin delegación no cuenta como repetida', () => {
      assert.deepEqual(
        delegationClashes({
          name: '1',
          players: [withDelegation(1, ''), withDelegation(2, ' '), withDelegation(3, 'club a')],
        }),
        [],
      );
      // Independents (written in any way) don't share a delegation either.
      assert.deepEqual(
        delegationClashes({
          name: '1',
          players: [
            withDelegation(1, 'Independiente'),
            withDelegation(2, ' independiente '),
            withDelegation(3, 'Sin delegación'),
          ],
        }),
        [],
      );
      assert.deepEqual(
        delegationClashes({
          name: '1',
          players: [withDelegation(1, 'Club A'), withDelegation(2, 'club a ')],
        }),
        ['Club A'],
      );
    });
  });
});

describe('sets y partidos', () => {
  it('un set vale con 11 y diferencia de 2, o más de 11 con diferencia exacta de 2', () => {
    assert.equal(setWinner([11, 9]), 0);
    assert.equal(setWinner([11, 10]), null);
    assert.equal(setWinner([10, 12]), 1);
    assert.equal(setWinner([13, 10]), null);
    assert.equal(setWinner([null, 11]), null);
  });

  it('setWinner con otras reglas: sets a 21 y diferencia de 1', () => {
    const rules = {
      setsPerMatch: 3,
      scoring: 'points' as const,
      gamePoints: 21,
      winMargin: 1,
      points: { win: 2, loss: 1, walkover: 0 },
    };
    assert.equal(setWinner([21, 20], rules), 0);
    assert.equal(setWinner([22, 20], rules), null);
    assert.equal(setWinner([11, 9], rules), null);
    assert.equal(
      summarizeMatch(
        {
          sets: [
            [21, 3],
            [21, 4],
            [null, null],
          ],
        },
        rules,
      ).finished,
      true,
    );
  });

  it('un W.O. cuenta como 3-0 y 33-0', () => {
    const summary = summarizeMatch({ sets: [], walkover: 1 });
    assert.equal(summary.winner, 0);
    assert.deepEqual(summary.sets, [3, 0]);
    assert.deepEqual(summary.points, [33, 0]);
  });

  describe('solo con el marcador final en sets', () => {
    const bySets = { ...DEFAULT_RULES, scoring: 'sets' as const };

    it('un 3-1 termina el partido; un marcador imposible no', () => {
      const won = summarizeMatch({ sets: [], score: [1, 3] }, bySets);
      assert.equal(won.finished, true);
      assert.equal(won.winner, 1);
      assert.deepEqual(won.sets, [1, 3]);
      assert.deepEqual(won.points, [0, 0]);
      // Best of 5: nobody reached 3, or both did.
      assert.equal(summarizeMatch({ sets: [], score: [2, 1] }, bySets).finished, false);
      assert.equal(summarizeMatch({ sets: [], score: [3, 3] }, bySets).finished, false);
      assert.equal(summarizeMatch({ sets: [], score: [3, null] }, bySets).started, true);
    });

    it('la notación es el marcador desde cada lado', () => {
      const result = { sets: [], score: [3, 1] as [number, number] };
      assert.equal(setNotation(result, 0, bySets), '3-1');
      assert.equal(setNotation(result, 1, bySets), '1-3');
    });

    it('en el desempate no se usa el cociente de puntos (regla 4)', () => {
      // Triple tie where only points could have separated them: unresolved (draw).
      const group: Group = { name: '1', players: [player(1), player(2), player(3)] };
      // Order of a group of 3: 1-3, 1-2, 2-3. Each wins one 3-1.
      const results: Results = {
        [matchKey(0, 0)]: { sets: [], score: [1, 3] },
        [matchKey(0, 1)]: { sets: [], score: [3, 1] },
        [matchKey(0, 2)]: { sets: [], score: [3, 1] },
      };
      const { ties } = computeGroupTable(group, 0, results, bySets);
      assert.equal(ties[0]?.decidedBy, 'unresolved');
    });
  });
});

describe('tabla del grupo', () => {
  const group: Group = { name: '1', players: [player(1), player(2), player(3), player(4)] };

  /** Results by pairing order for a group at index 0. */
  const resultsFor = (matches: SetScore[][], walkovers: Record<number, 0 | 1> = {}): Results =>
    Object.fromEntries(
      matches.map((sets, index) => [
        matchKey(0, index),
        index in walkovers ? { sets: [], walkover: walkovers[index] } : { sets },
      ]),
    );

  it('victoria 2 puntos, derrota 1, W.O. 0', () => {
    // Order: 1-3, 2-4, 1-2, 3-4, 1-4, 2-3. Lower number always wins; 4 doesn't show up vs 2.
    const results = resultsFor(
      [score(3, 0), [], score(3, 0), score(3, 0), score(3, 0), score(3, 0)],
      { 1: 1 },
    );
    const { rows } = computeGroupTable(group, 0, results);
    assert.deepEqual(
      rows.map((row) => [row.position, row.points]),
      [
        [1, 6],
        [2, 5],
        [3, 4],
        [4, 2],
      ],
    );
  });

  it('triple empate: se resuelve solo con los partidos entre los empatados (sets)', () => {
    // 1 beats 2 3-0, 2 beats 3 3-0, 3 beats 1 3-2; everyone beats 4.
    const results = resultsFor([
      score(2, 3), // 1-3: 3 wins
      score(3, 0), // 2-4
      score(3, 0), // 1-2
      score(3, 0), // 3-4
      score(3, 0), // 1-4
      score(3, 0), // 2-3
    ]);
    const { rows, ties } = computeGroupTable(group, 0, results);
    assert.deepEqual(
      rows.map((row) => row.position),
      [1, 2, 3, 4],
    );
    assert.equal(ties.length, 1);
    assert.equal(ties[0].players.length, 3);
    assert.equal(ties[0].decidedBy, 'sets');
    assert.deepEqual(
      getQualifiers(group, 0, results, 2).map((row) => row?.player.bib),
      [1, 2],
    );
  });

  it('triple empate sin resolver: el orden lo define el organizador (sorteo)', () => {
    // 1, 2 and 3 beat each other in a circle by W.O. and all beat 4: everything is equal.
    // Order: 1-3, 2-4, 1-2, 3-4, 1-4, 2-3.
    const results = resultsFor([[], [], [], [], [], []], {
      0: 1, // 1 beats 3
      1: 1, // 2 beats 4
      2: 0, // 2 beats 1
      3: 1, // 3 beats 4
      4: 1, // 1 beats 4
      5: 0, // 3 beats 2
    });
    const open = computeGroupTable(group, 0, results);
    assert.equal(open.ties[0]?.decidedBy, 'unresolved');
    // Only the matches among the three count: each is 3-3 in sets and 2 points (the
    // 3-0 wins against player 4 aren't there).
    assert.deepEqual(
      open.ties[0]?.players.map((stats) => [stats.matchPoints, stats.setsWon, stats.setsLost]),
      [
        [2, 3, 3],
        [2, 3, 3],
        [2, 3, 3],
      ],
    );
    assert.deepEqual(getQualifiers(group, 0, results, 2), [null, null]);

    // The draw: 3, then 1, then 2.
    const drawn: Group = { ...group, tieOrder: ['p3', 'p1', 'p2'] };
    const { rows, ties } = computeGroupTable(drawn, 0, results);
    assert.equal(ties[0]?.decidedBy, 'draw');
    assert.deepEqual(
      rows.map((row) => [row.player.bib, row.position, row.tieUnresolved]),
      [
        [1, 2, false],
        [2, 3, false],
        [3, 1, false],
        [4, 4, false],
      ],
    );
    assert.deepEqual(
      getQualifiers(drawn, 0, results, 2).map((row) => row?.player.bib),
      [3, 1],
    );
    // An order that leaves one of them out doesn't apply.
    const partial = computeGroupTable({ ...group, tieOrder: ['p3', 'p1'] }, 0, results);
    assert.equal(partial.ties[0]?.decidedBy, 'unresolved');
  });

  it('sin terminar el grupo no hay clasificados', () => {
    const results = resultsFor([score(3, 0)]);
    assert.deepEqual(getQualifiers(group, 0, results, 2), [null, null]);
  });
});

describe('cambios manuales de grupo', () => {
  it('un jugador traído de otro grupo se intercambia con el que sale', () => {
    const [a, b, c, d, e, f] = [1, 2, 3, 4, 5, 6].map((bib) => player(bib));
    const groups: Group[] = [
      { name: '1', players: [a, b, c] },
      { name: '2', players: [d, e, f] },
    ];
    const { groups: next, touched } = replaceGroupPlayers(groups, 0, [a, e, c]);
    assert.deepEqual(
      next.map((group) => group.players.map((p) => p.bib)),
      [
        [1, 5, 3],
        [4, 2, 6],
      ],
    );
    assert.deepEqual(touched.toSorted(), [0, 1]);
  });
});

describe('llaves: avance de ganadores', () => {
  // Cuadro de 8 con 3 grupos: 1.º G1 y 1.º G2 pasan con bye.
  const draw: KnockoutDraw = {
    size: 8,
    warnings: [],
    slots: [
      { kind: 'qualifier', place: 1, groupIndex: 0 },
      { kind: 'bye' },
      { kind: 'qualifier', place: 2, groupIndex: 2 },
      { kind: 'qualifier', place: 1, groupIndex: 2 },
      { kind: 'qualifier', place: 2, groupIndex: 1 },
      { kind: 'qualifier', place: 2, groupIndex: 0 },
      { kind: 'bye' },
      { kind: 'qualifier', place: 1, groupIndex: 1 },
    ],
  };
  // groupIndex * 10 + place → bib, so 1.º G1 = Nr. 1, 2.º G3 = Nr. 22…
  const known = (slot: { place: 1 | 2; groupIndex: number }) =>
    player(slot.groupIndex * 10 + slot.place);

  it('el bye pasa directo y sin resultados el resto queda pendiente', () => {
    const { rounds, champion } = playKnockout(draw, known, {}, DEFAULT_RULES);
    assert.deepEqual(
      rounds.map((matches) => matches.length),
      [4, 2, 1],
    );
    assert.equal(rounds[0][0].playable, false);
    assert.deepEqual(rounds[0][0].advances, { kind: 'player', player: player(1) });
    assert.equal(rounds[0][1].playable, true);
    assert.equal(rounds[0][1].advances.kind, 'pending');
    assert.equal(champion, null);
  });

  it('el ganador avanza al partido siguiente hasta el campeón', () => {
    const results: Results = {
      [knockoutMatchKey(0, 1)]: { sets: score(1, 3) }, // gana 1.º G3 (Nr. 21)
      [knockoutMatchKey(0, 2)]: { sets: score(3, 0) }, // gana 2.º G2 (Nr. 12)
      [knockoutMatchKey(1, 0)]: { sets: [], walkover: 0 }, // Nr. 1 no se presenta
      [knockoutMatchKey(1, 1)]: { sets: score(3, 2) }, // Nr. 12 gana a Nr. 11
      [knockoutMatchKey(2, 0)]: { sets: score(0, 3) }, // Nr. 12 gana la final
    };
    const { rounds, champion } = playKnockout(draw, known, results, DEFAULT_RULES);
    assert.deepEqual(rounds[1][0].entrants, [
      { kind: 'player', player: player(1) },
      { kind: 'player', player: player(21) },
    ]);
    assert.deepEqual(rounds[1][1].entrants[1], { kind: 'player', player: player(11) });
    assert.deepEqual(rounds[2][0].entrants, [
      { kind: 'player', player: player(21) },
      { kind: 'player', player: player(12) },
    ]);
    assert.deepEqual(champion, player(12));
  });

  it('con un grupo sin decidir, su lugar queda pendiente', () => {
    const { rounds } = playKnockout(
      draw,
      (slot) => (slot.groupIndex === 2 ? null : known(slot)),
      {},
      DEFAULT_RULES,
    );
    assert.deepEqual(rounds[0][1].entrants, [{ kind: 'pending' }, { kind: 'pending' }]);
  });

  it('el siguiente partido de cada cruce', () => {
    assert.deepEqual(nextMatchOf(8, 0, 3), { round: 1, index: 1, side: 1 });
    assert.deepEqual(nextMatchOf(8, 1, 0), { round: 2, index: 0, side: 0 });
    assert.equal(nextMatchOf(8, 2, 0), null);
  });

  describe('clasificación final', () => {
    // Same bracket as above: Nr. 12 is champion, Nr. 21 runner-up, Nr. 1 and Nr. 11 lose
    // the semifinals, Nr. 22 and Nr. 2 the quarterfinals (the other two had byes).
    const results: Results = {
      [knockoutMatchKey(0, 1)]: { sets: score(1, 3) },
      [knockoutMatchKey(0, 2)]: { sets: score(3, 0) },
      [knockoutMatchKey(1, 0)]: { sets: [], walkover: 0 },
      [knockoutMatchKey(1, 1)]: { sets: score(3, 2) },
      [knockoutMatchKey(2, 0)]: { sets: score(0, 3) },
    };
    // Players eliminated in the groups: three 3rds and one 4th.
    const groupPlacings = [
      { player: player(3), position: 3 },
      { player: player(13), position: 3 },
      { player: player(23), position: 3 },
      { player: player(4), position: 4 },
      { player: player(1), position: 1 },
    ];
    const positions = (ranking: RankingEntry[] | null) =>
      ranking?.map((entry) => [entry.position, 'bib' in entry.player ? entry.player.bib : null]);

    it('sin partido por el 3.er puesto, los dos semifinalistas comparten el 3.º', () => {
      const played = playKnockout(draw, known, results, DEFAULT_RULES);
      assert.equal(played.thirdPlace, null);
      assert.deepEqual(positions(finalRanking(played, groupPlacings)), [
        [1, 12],
        [2, 21],
        [3, 1],
        [3, 11],
        [5, 22],
        [5, 2],
        [7, 3],
        [7, 13],
        [7, 23],
        [10, 4],
      ]);
    });

    it('con partido por el 3.er puesto, lo juegan los perdedores de semifinal', () => {
      const pending = playKnockout(draw, known, results, DEFAULT_RULES, true);
      assert.deepEqual(pending.thirdPlace?.entrants, [
        { kind: 'player', player: player(1) },
        { kind: 'player', player: player(11) },
      ]);
      // Champion known, but the tournament isn't over until 3rd place is decided.
      assert.equal(finalRanking(pending, groupPlacings), null);

      const played = playKnockout(
        draw,
        known,
        { ...results, [knockoutMatchKey(2, 1)]: { sets: score(0, 3) } }, // Nr. 11 wins
        DEFAULT_RULES,
        true,
      );
      assert.deepEqual(positions(finalRanking(played, groupPlacings))?.slice(0, 5), [
        [1, 12],
        [2, 21],
        [3, 11],
        [4, 1],
        [5, 22],
      ]);
    });
  });
});

describe('llaves', () => {
  it('cabezas de serie en un cuadro de 64 como la planilla', () => {
    // 1 arriba, 2 abajo, 3 y 4 en el medio (arriba y abajo), 5-8 en los cuartos, en orden fijo.
    assert.deepEqual(seedPositions(64, 8), [1, 64, 32, 33, 16, 49, 17, 48]);
    assert.deepEqual(seedPositions(16, 8), [1, 16, 8, 9, 4, 13, 5, 12]);
  });

  it('los byes van en el orden de la tabla del organizador', () => {
    assert.deepEqual(byePositions(4, 1), [2]);
    assert.deepEqual(byePositions(8, 3), [2, 7, 3]);
    assert.deepEqual(byePositions(16, 7), [2, 15, 7, 10, 3, 14, 6]);
    assert.deepEqual(
      byePositions(32, 15),
      [2, 31, 15, 18, 7, 26, 10, 23, 3, 30, 14, 19, 6, 27, 11],
    );
    assert.deepEqual(
      byePositions(64, 31),
      [
        2, 63, 31, 34, 15, 50, 18, 47, 7, 58, 26, 39, 10, 55, 23, 42, 3, 62, 30, 35, 14, 51, 19, 46,
        6, 59, 27, 38, 11, 54, 22,
      ],
    );
    // Only as many as needed, from the first.
    assert.deepEqual(byePositions(16, 3), [2, 15, 7]);
    assert.deepEqual(byePositions(16, 0), []);
    // Never two byes facing each other.
    for (const size of [4, 8, 16, 32, 64, 128]) {
      const matches = byePositions(size, size / 2 - 1).map((position) => Math.ceil(position / 2));
      assert.equal(new Set(matches).size, matches.length, `cuadro de ${String(size)}`);
    }
  });

  it('la siembra 3 de la misma liga que la 1 va a la mitad de abajo (la 4 sube)', () => {
    // Winners of groups 1 and 3 from Medellín, the rest each from its own club.
    const playerOf = (slot: { place: 1 | 2; groupIndex: number }): Player => ({
      ...player(slot.groupIndex * 10 + slot.place),
      delegation:
        slot.place === 1 && (slot.groupIndex === 0 || slot.groupIndex === 2)
          ? 'Medellín'
          : `Club ${String(slot.groupIndex)}-${String(slot.place)}`,
    });
    const at = (draw: KnockoutDraw, position: number) => draw.slots[position - 1];
    // 8 groups, bracket of 16: seed 3 to position 9 (bottom), seed 4 to 8 (top).
    const eight = drawKnockout(8, Math.random, playerOf);
    assert.deepEqual(at(eight, 9), { kind: 'qualifier', place: 1, groupIndex: 2 });
    assert.deepEqual(at(eight, 8), { kind: 'qualifier', place: 1, groupIndex: 3 });
    // Only winners (5 in a bracket of 8, 3 byes): seed 3 goes down and takes its bye along.
    const five = drawKnockout(5, Math.random, playerOf, 1);
    assert.deepEqual(
      five.slots.map((slot) =>
        slot.kind === 'qualifier' ? `G${String(slot.groupIndex + 1)}` : '-',
      ),
      ['G1', '-', 'G5', 'G4', 'G3', '-', '-', 'G2'],
    );
  });

  it('el 2.º siempre cae en la mitad contraria a su 1.º', () => {
    for (let run = 0; run < 500; run++) {
      for (const groupCount of [2, 3, 4, 5, 8, 12, 16, 32]) {
        const draw = drawKnockout(groupCount);
        assert.deepEqual(draw.warnings, [], `${String(groupCount)} grupos`);
        assert.equal(draw.slots.filter((slot) => slot.kind === 'qualifier').length, groupCount * 2);
      }
    }
  });

  it('en la primera ronda separa a los de la misma delegación si se puede', () => {
    // Every qualifier from a different club, except the 2.º of group 1 and the 1.º of
    // group 2 (both Club A): they must never meet in the first round.
    const clubA = (slot: { place: 1 | 2; groupIndex: number }) =>
      (slot.place === 2 && slot.groupIndex === 0) || (slot.place === 1 && slot.groupIndex === 1);
    const playerOf = (slot: { place: 1 | 2; groupIndex: number }): Player => ({
      ...player(slot.groupIndex * 10 + slot.place),
      delegation: clubA(slot) ? 'Club A' : `Club ${String(slot.groupIndex)}-${String(slot.place)}`,
    });
    for (let run = 0; run < 300; run++) {
      const draw = drawKnockout(4, Math.random, playerOf);
      // Also: every runner-up still sits in the half opposite its group winner.
      assert.deepEqual(draw.warnings, []);
      const second = draw.slots.findIndex(
        (slot) => slot.kind === 'qualifier' && slot.place === 2 && slot.groupIndex === 0,
      );
      const opponent = draw.slots[second % 2 === 0 ? second + 1 : second - 1];
      assert.notDeepEqual(opponent, { kind: 'qualifier', place: 1, groupIndex: 1 });
    }
  });

  it('primeros de grupo de la misma delegación: lo más lejos posible en el cuadro', () => {
    // Winners of groups 1 and 3 (and 7 with 8 groups) are from Antioquia; the rest each from
    // their own club.
    const antioquia = new Set([0, 2, 6]);
    const playerOf = (slot: { place: 1 | 2; groupIndex: number }): Player => ({
      ...player(slot.groupIndex * 10 + slot.place),
      delegation:
        slot.place === 1 && antioquia.has(slot.groupIndex)
          ? 'Antioquia'
          : `Club ${String(slot.groupIndex)}-${String(slot.place)}`,
    });
    const positionOf = (slots: BracketSlot[], groupIndex: number) =>
      slots.findIndex(
        (slot) => slot.kind === 'qualifier' && slot.place === 1 && slot.groupIndex === groupIndex,
      );
    for (let run = 0; run < 300; run++) {
      // 4 groups (bracket of 8): the 1.º G3 goes to the bottom half, away from the 1.º G1.
      const four = drawKnockout(4, Math.random, playerOf);
      assert.deepEqual(four.warnings, []);
      assert.ok(positionOf(four.slots, 2) >= four.size / 2, 'G3 en la mitad de abajo');

      // 8 groups (bracket of 16): G3 in the other half from G1, and G7 in the quarter that
      // has neither of them.
      const eight = drawKnockout(8, Math.random, playerOf);
      const quarter = (groupIndex: number) =>
        Math.floor(positionOf(eight.slots, groupIndex) / (eight.size / 4));
      assert.ok(positionOf(eight.slots, 2) >= eight.size / 2, 'G3 en la mitad de abajo');
      assert.notEqual(quarter(6), quarter(0));
      assert.notEqual(quarter(6), quarter(2));
    }
  });

  it('sin delegaciones repetidas, las siembras quedan como la tabla (3 arriba, 4 abajo)', () => {
    for (let run = 0; run < 50; run++) {
      const draw = drawKnockout(4);
      const winnerAt = (groupIndex: number) =>
        draw.slots.findIndex(
          (slot) => slot.kind === 'qualifier' && slot.place === 1 && slot.groupIndex === groupIndex,
        ) + 1;
      assert.deepEqual([0, 1, 2, 3].map(winnerAt), [1, 8, 4, 5]);
    }
  });

  it('con 3 grupos (cuadro de 8) los 2 mejores primeros pasan con bye', () => {
    const draw = drawKnockout(3);
    assert.equal(draw.size, 8);
    assert.equal(draw.slots[1].kind, 'bye'); // next to 1.º G1 (position 1)
    assert.equal(draw.slots[6].kind, 'bye'); // next to 1.º G2 (position 8)
  });

  it('mover a mano intercambia posiciones sin perder ni duplicar a nadie', () => {
    const draw = drawKnockout(4);
    const moved = moveSlot(draw, 2, { kind: 'qualifier', place: 2, groupIndex: 0 });
    assert.deepEqual(moved.slots[1], { kind: 'qualifier', place: 2, groupIndex: 0 });
    const keys = (slots: typeof draw.slots) => slots.map((slot) => JSON.stringify(slot)).toSorted();
    assert.deepEqual(keys(moved.slots), keys(draw.slots));
    // 1.º and 2.º of group 1 are now both in the top half (positions 1 and 2).
    assert.ok(
      moved.warnings.some((warning) => warning.includes('grupo 1 están en la misma mitad')),
    );
  });
});

describe('parejas', () => {
  const of = (delegation: string, bib: number, ranking: number | null): Player => ({
    ...player(bib, ranking),
    name: `J${String(bib)}`,
    delegation,
  });
  const pair = (id: string, a: Player, b: Player): Pair => ({
    id,
    modality: 'Dobles',
    category: 'U15',
    label: null,
    members: [a, b],
  });

  it('el ranking de la pareja es la suma de los dos (sin ninguno, no tiene)', () => {
    const strong = pair('a', of('JERICÓ', 1, 300), of('JERICÓ', 2, 200));
    const half = pair('b', of('AMAGÁ', 3, 450), of('AMAGÁ', 4, null));
    const none = pair('c', of('VENECIA', 5, null), of('VENECIA', 6, null));
    assert.equal(rankingOf(strong), 500);
    assert.equal(rankingOf(half), 450);
    assert.equal(rankingOf(none), null);
    assert.deepEqual(
      sortByRanking([none, half, strong]).map((entry) => entry.id),
      ['a', 'b', 'c'],
    );
    assert.equal(participantName(strong), 'J1 / J2');
  });

  it('una pareja de dos ligas choca con cualquiera de ellas', () => {
    const mixed = pair('a', of('Jericó', 1, null), of('AMAGÁ', 2, null));
    const amaga = pair('b', of('Amagá', 3, null), of('amagá ', 4, null));
    const venecia = pair('c', of('VENECIA', 5, null), of('VENECIA', 6, null));
    assert.deepEqual(
      delegationsOf(mixed).map(({ name }) => name),
      ['Jericó', 'AMAGÁ'],
    );
    assert.equal(sameDelegation(mixed, amaga), true);
    assert.equal(sameDelegation(mixed, venecia), false);
    // A player against a pair: also through either of its players.
    assert.equal(sameDelegation(of('JERICÓ', 7, null), mixed), true);
  });

  it('llave directa: siembra por la suma del ranking y los byes van contra los mejores', () => {
    const pairs = [
      pair('c', of('C', 5, 100), of('C', 6, 100)),
      pair('a', of('A', 1, 500), of('A', 2, 500)),
      pair('e', of('E', 9, 10), of('E', 10, 10)),
      pair('b', of('B', 3, 300), of('B', 4, 300)),
      pair('d', of('D', 7, 50), of('D', 8, 50)),
    ];
    const draw = drawDirectKnockout(pairs);
    assert.equal(draw.size, 8);
    const at = (position: number) => draw.slots[position - 1];
    // Seed 1 at the top, seed 2 at the bottom, each with a bye (3 byes: the 3rd faces a pair
    // of the middle tier).
    assert.deepEqual(at(1), { kind: 'entry', id: 'a' });
    assert.deepEqual(at(2), { kind: 'bye' });
    assert.deepEqual(at(8), { kind: 'entry', id: 'b' });
    assert.deepEqual(at(7), { kind: 'bye' });
    assert.equal(draw.slots.filter((slot) => slot.kind === 'bye').length, 3);
    assert.deepEqual(
      draw.slots.flatMap((slot) => (slot.kind === 'entry' ? [slot.id] : [])).toSorted(),
      ['a', 'b', 'c', 'd', 'e'],
    );
    assert.deepEqual(draw.warnings, []);
  });

  it('llave directa: los de la misma delegación se cruzan lo más tarde posible', () => {
    const pairs = [
      pair('a1', of('A', 1, 400), of('A', 2, 400)),
      pair('b1', of('B', 3, 300), of('B', 4, 300)),
      pair('a2', of('A', 5, 200), of('A', 6, 200)),
      pair('b2', of('B', 7, 100), of('B', 8, 100)),
    ];
    for (let draw = 0; draw < 20; draw++) {
      const { slots } = drawDirectKnockout(pairs);
      // a2 goes to the half of b1 (it meets a1 only in the final), b2 to a1's.
      assert.deepEqual(
        slots.map((slot) => (slot.kind === 'entry' ? slot.id : 'bye')),
        ['a1', 'b2', 'a2', 'b1'],
      );
    }
  });

  it('llave directa sin siembra: todos una vez, y nunca bye contra bye', () => {
    for (let count = 2; count <= 20; count++) {
      const pairs = Array.from({ length: count }, (_, index) =>
        pair(`p${String(index)}`, of(`L${String(index % 3)}`, index * 2, null), of('X', 0, null)),
      );
      for (const seeded of [true, false]) {
        const draw = drawDirectKnockout(pairs, Math.random, seeded);
        const ids = draw.slots.flatMap((slot) => (slot.kind === 'entry' ? [slot.id] : []));
        assert.equal(new Set(ids).size, count);
        assert.equal(ids.length, count);
        assert.deepEqual(draw.warnings, []);
      }
    }
  });

  it('dobles: dos del mismo género; mixtos: un hombre y una mujer', () => {
    const man = { name: 'Juan', gender: 'M' as const };
    const woman = { name: 'Eva', gender: 'F' as const };
    assert.equal(pairGenderProblem('Dobles', man, { ...man, name: 'Luis' }), null);
    assert.match(pairGenderProblem('Dobles', man, woman) ?? '', /dos hombres o dos mujeres/);
    assert.equal(pairGenderProblem('Dobles mixtos', man, woman), null);
    assert.match(pairGenderProblem('Dobles mixtos', woman, woman) ?? '', /un hombre y una mujer/);
    assert.match(pairGenderProblem('Dobles', man, { name: 'Sin', gender: null }) ?? '', /Sin/);
  });

  it('las etiquetas forman parejas por delegación, categoría y etiqueta', () => {
    const entry = (
      name: string,
      delegation: string,
      category: string,
      label: string,
      gender: 'F' | 'M' = 'M',
    ): LabeledPlayer<string> => ({ item: name, name, delegation, gender, category, label });
    const { pairs, warnings } = pairsFromLabels('Dobles', [
      entry('A', 'JERICÓ', 'U13', 'DM1'),
      entry('B', 'Jericó', 'U13', 'DM1'), // same delegation, written another way
      entry('C', 'JERICÓ', 'U13', 'DM2'), // alone in U13…
      entry('D', 'JERICÓ', 'U15', 'DM2'), // …and its label alone in U15
      entry('E', 'AMAGÁ', 'U13', 'DM1'),
      entry('F', 'AMAGÁ', 'U13', 'DM1'),
      entry('G', 'AMAGÁ', 'U13', 'DM1'), // three with one label
      entry('H', 'VENECIA', 'U13', 'DM1'),
      entry('I', 'VENECIA', 'U13', 'DM1', 'F'), // a man and a woman
      entry('J', 'URRAO', 'U13', 'DF1'),
      entry('K', 'URRAO', 'U13', 'DF1'), // two men with a women's label
    ]);
    assert.deepEqual(pairs, [
      { category: 'U13', label: 'DM1', members: ['A', 'B'] },
      { category: 'U13', label: 'DF1', members: ['J', 'K'] },
    ]);
    assert.deepEqual(warnings, [
      'DM2 de JERICÓ (U13): C no tiene pareja en su categoría. Hay otro DM2 de JERICÓ en U15 (D): si juegan juntos, arma la pareja a mano.',
      'DM2 de JERICÓ (U15): D no tiene pareja en su categoría. Hay otro DM2 de JERICÓ en U13 (C): si juegan juntos, arma la pareja a mano.',
      'DM1 de AMAGÁ (U13): 3 jugadores con la misma etiqueta (E, F, G); arma las parejas a mano.',
      'DM1 de VENECIA (U13): en dobles juegan dos hombres o dos mujeres (un hombre y una mujer juegan dobles mixtos); no se forma la pareja.',
      'DF1 de URRAO (U13): la etiqueta es de dobles femenino, pero J y K son hombres; se forma la pareja igual.',
    ]);
  });
});

describe('inscripción', () => {
  it('el Nr. nuevo sigue después del más alto (no rellena huecos)', () => {
    assert.equal(nextFreeBib([]), 1);
    assert.equal(nextFreeBib([player(1), player(2), player(4)]), 5);
    assert.equal(nextFreeBib([player(1), player(2)], [3]), 4);
  });

  it('ranking de mayor a menor, sin ranking al final', () => {
    const sorted = sortByRanking([player(1, null), player(2, 1500), player(3, 2000)]);
    assert.deepEqual(
      sorted.map((p) => p.bib),
      [3, 2, 1],
    );
  });

  it('la plantilla: CATEGORÍA PROPIA DEL JUGADOR y una X en las otras categorías', () => {
    const { players, errors } = readPlayerRows([
      [
        'NOMBRE',
        'LIGA',
        'GÉNERO',
        'IND',
        'CATEGORÍA PROPIA DEL JUGADOR',
        'U19',
        'MAYORES',
        'LIBRE',
      ],
      ['Sara', 'Club', 'F', 'X', 'U15', 'X', '', 'X'],
      ['Martín', 'Club', 'M', 'X', 'Mayores', '', '', ''],
    ]);
    assert.deepEqual(errors, []);
    assert.deepEqual(
      players.map((entry) => [entry.name, entry.category, entry.categories]),
      [
        ['Sara', 'U15', ['U15', 'U19', 'Libre']],
        ['Martín', 'Mayores', undefined],
      ],
    );
  });

  it('una lista sin encabezado se lee como nombre, delegación, ranking (individual)', () => {
    const { players, errors } = readPlayerRows(
      textToRows('Ana Gómez, Club Sur, 1700\nPedro Lara; Liga Este\n\nMal Ranking, X, abc'),
    );
    assert.deepEqual(
      players.map((entry) => [entry.name, entry.delegation, entry.ranking]),
      [
        ['Ana Gómez', 'Club Sur', 1700],
        ['Pedro Lara', 'Liga Este', null],
      ],
    );
    assert.deepEqual(players[0]?.modalities, INDIVIDUAL_ONLY);
    assert.deepEqual(errors, ['Fila 4: el ranking «abc» no es un número.']);
  });

  describe('planilla de la federación', () => {
    // Same columns as the federation's spreadsheet (title row above the headers).
    const rows = [
      ['INSCRIPCIONES'],
      [
        'NUMBER',
        'ID',
        'NOMBRE',
        'LIGA',
        'CÓDIGO',
        'GÉNERO',
        'RK_POINTS',
        'RK_POSITION',
        'TEAM',
        'FECH NAC',
        'Remarks',
        'IND',
        'DB',
        'DX',
        'CATEG',
      ],
      [
        '1',
        '',
        'Vanesa Mazo',
        'AMAGÁ',
        'AMAGÁ',
        'F',
        '1500',
        '3',
        '',
        '',
        '',
        'X',
        '',
        'DX1',
        'SUB19',
      ],
      [
        '3',
        '',
        'Ana Sofia Montoya',
        'JARDÍN',
        'JARDÍN',
        'F',
        '',
        '',
        '201',
        '',
        '',
        'x',
        'DF1',
        '',
        'U15',
      ],
      [
        '8',
        '',
        'Martín Puerta',
        '',
        'AMAGÁ',
        'M',
        '',
        '',
        '102',
        '',
        '',
        'X',
        'DM1',
        'DX1',
        'JUVENIL',
      ],
      // Mixed doubles only (no X in IND): read, without individual.
      [
        '42',
        '',
        'Daniela Uribe',
        'AMAGÁ',
        'AMAGÁ',
        'F',
        '',
        '',
        '',
        '',
        '',
        '',
        '',
        'DX1',
        'SUB19',
      ],
      ['9', '', 'Santiago Tirado', 'AMAGÁ', 'AMAGÁ', 'X', '', '', '', '', '', 'X', '', '', 'SUB19'],
      // A team only (TEAM, no IND, DB nor DX): read, with its team code.
      ['10', '', 'Luis Mesa', 'AMAGÁ', 'AMAGÁ', 'M', '', '', '201', '', '', '', '', '', 'SUB19'],
      // Nothing at all: skipped, not an error.
      ['11', '', 'Pedro Gil', 'AMAGÁ', 'AMAGÁ', 'M', '', '', '', '', '', '', '', '', 'SUB19'],
    ];

    it('lee por encabezado individual, dobles (DB), mixtos (DX) y equipos (TEAM); el resto se omite', () => {
      const { players, errors, skipped } = readPlayerRows(rows);
      assert.equal(skipped, 1);
      assert.deepEqual(errors, ['Fila 7: el género «X» debe ser F o M.']);
      assert.deepEqual(
        players.map((entry) => [entry.bib, entry.name, entry.delegation, entry.gender]),
        [
          [1, 'Vanesa Mazo', 'AMAGÁ', 'F'],
          [3, 'Ana Sofia Montoya', 'JARDÍN', 'F'],
          // Empty league: the code is used.
          [8, 'Martín Puerta', 'AMAGÁ', 'M'],
          [42, 'Daniela Uribe', 'AMAGÁ', 'F'],
          [10, 'Luis Mesa', 'AMAGÁ', 'M'],
        ],
      );
      // CÓDIGO is the delegation code (uppercase).
      assert.deepEqual(
        players.map((entry) => entry.delegationCode),
        ['AMAGÁ', 'JARDÍN', 'AMAGÁ', 'AMAGÁ', 'AMAGÁ'],
      );
      // RK_POINTS is the ranking; DB and DX are the pair labels, TEAM the team code.
      assert.equal(players[0]?.ranking, 1500);
      assert.deepEqual(players[2]?.modalities, {
        individual: true,
        doubles: 'DM1',
        mixed: 'DX1',
        team: '102',
      });
      assert.deepEqual(players[3]?.modalities, {
        individual: false,
        doubles: null,
        mixed: 'DX1',
        team: null,
      });
      assert.deepEqual(players[4]?.modalities, {
        individual: false,
        doubles: null,
        mixed: null,
        team: '201',
      });
      // JUVENIL in CATEG is U15 (PREJUVENIL, U13).
      assert.deepEqual(
        players.map((entry) => entry.category),
        ['U19', 'U15', 'U15', 'U19', 'U19'],
      );
    });
    it('un código de liga es de una sola liga, y una liga tiene un solo código', () => {
      const registered = [{ delegation: 'Antioquia', delegationCode: 'ANT' }];
      assert.equal(delegationCodeOf(' ant '), 'ANT');
      assert.equal(delegationCodeOf(''), null);
      assert.equal(delegationCodeConflict(registered, 'ANTIOQUIA', 'ANT'), null);
      assert.equal(delegationCodeConflict(registered, 'Bogotá', 'BOG'), null);
      assert.equal(delegationCodeConflict(registered, 'Antioquia', null), null);
      assert.equal(
        delegationCodeConflict(registered, 'Bogotá', 'ANT'),
        'el código ANT ya es de Antioquia',
      );
      assert.equal(
        delegationCodeConflict(registered, 'antioquia', 'ANQ'),
        'Antioquia ya tiene el código ANT',
      );
    });
    it('normaliza las categorías conocidas', () => {
      assert.equal(categoryName('SUB-11'), 'U11');
      assert.equal(categoryName('Sub 19'), 'U19');
      assert.equal(categoryName('U-13'), 'U13');
      assert.equal(categoryName('u15'), 'U15');
      assert.equal(categoryName('JUVENIL'), 'U15');
      // Libre (integrado) is its own category: men and women together, unlike Mayores.
      assert.equal(categoryName('Libre'), 'Libre');
      assert.equal(categoryName('LIBRE INTEGRADO'), 'Libre');
      assert.equal(categoryName('Abierto Integrado'), 'Libre');
      assert.equal(categoryName('MAYORES'), 'Mayores');
      assert.equal(categoryName(' '), null);
    });
  });

  it('sugiere como la misma liga los nombres que se parecen', () => {
    const alike: [string, string][] = [
      ['El Carmen de Viboral', 'Carmen de viboral'],
      ['CARMEN', 'El Carmen de Viboral'],
      ['Retiro', 'CLUB DE TENIS DE MESA EL RETIRO'],
      ['Indere, La Estrella', 'Indere la estrella'],
      ['Sord@s ANTIOQUIA', 'Sordos Antioquía'],
      ['Tenis de mesa Ríonegro', 'Club de tenis de mesa de Rionegro'],
    ];
    for (const [a, b] of alike) assert.ok(leaguesLookAlike(a, b), `${a} ~ ${b}`);
    const different: [string, string][] = [
      ['Esparta', 'Envigado'],
      ['UdeA', 'Universidad de Antioquia'],
      ['Academia T.T Antioquia', 'Sordos Antioquia'],
      ['Club', 'Club Medellín'],
    ];
    for (const [a, b] of different) assert.ok(!leaguesLookAlike(a, b), `${a} ≠ ${b}`);
  });

  describe('listado de los clubes (NOMBRE Y APELLIDO, U11 … LIBRE)', () => {
    const header = [
      'NUMBER',
      'SIEMBRAS',
      'NOMBRE Y APELLIDO',
      'DELEGACION',
      'CÓDIGO',
      'GÉNERO',
      'RK_POINTS',
      'TEAM',
      'U11',
      'U13',
      'U15',
      'U19',
      'LIBRE',
      'EQUI',
      'NOMBRE',
      'CAT',
    ];
    const row = (...cells: string[]) =>
      [...cells, ...Array<string>(header.length).fill('')].slice(0, header.length);
    const rows = [
      header,
      row(
        '1',
        '1',
        'Celeste Cardona Diaz',
        'CLUB GUANE',
        'CLUB GUANE',
        'Femenino',
        '',
        '',
        'Sub 11',
      ),
      row(
        '3',
        '3',
        'Sara Chamorro',
        'El carmen de viboral',
        'El carmen de viboral',
        'Femenino',
        '',
        '',
        '',
        'Sub 13',
        'X',
      ),
      row(
        '11',
        '11',
        'Ana María Isaza',
        'Esparta',
        'ESP',
        'Femenino',
        '',
        '',
        '',
        '',
        '',
        '',
        'Abierto Integrado',
      ),
      // A 0 is "not signed up"; a row signed up for nothing plays nothing.
      row(
        '12',
        '12',
        'Luis Sin Categoría',
        'Esparta',
        'Esparta',
        'Masculino',
        '',
        '',
        '0',
        '0',
        '',
        '0',
      ),
      // Numbered but still empty, blank, and the legend at the bottom.
      row('168'),
      row('', '', ' ', '', '', '', '', '', '0', '0'),
      row('X', '', 'BYE', 'BYE', 'BYE'),
      row('Z', '', 'Z', 'Z', 'Z'),
      row('x', '', '', '', '', '', '', '', '', '', '', '', '', '', 'BYE'),
      row('nx', '', '', '', '', '', '', '', '', '', '', '', '', '', 'Will not play XD'),
    ];

    it('lee el nombre completo, las categorías escritas con su nombre y omite lo que no es un jugador', () => {
      const { players, errors, skipped } = readPlayerRows(rows);
      assert.deepEqual(errors, []);
      // Luis (signed up for nothing) and the «Z» of the legend.
      assert.equal(skipped, 2);
      assert.deepEqual(
        players.map((player) => [player.bib, player.name, player.category, player.categories]),
        [
          [1, 'Celeste Cardona Diaz', 'U11', ['U11']],
          [3, 'Sara Chamorro', 'U13', ['U13', 'U15']],
          [11, 'Ana María Isaza', 'Libre', ['Libre']],
        ],
      );
      assert.ok(players.every((player) => player.modalities?.individual));
    });

    it('un código que solo repite el nombre largo de la liga no es código', () => {
      const { players } = readPlayerRows(rows);
      assert.deepEqual(
        players.map((player) => [player.delegation, player.delegationCode]),
        [
          ['CLUB GUANE', null],
          ['El carmen de viboral', null],
          ['Esparta', 'ESP'],
        ],
      );
    });
  });
});

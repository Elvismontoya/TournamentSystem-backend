// Team (Equipos) rules: who makes a team, teams from the list's TEAM codes, names, the
// encounter (lineup, doubles, who plays each match, 3 wins), group tables and draws of teams.

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  computeGroupTable,
  delegationClashes,
  drawGroups,
  summarizeMatch,
  type GameResult,
  type Group,
  type MatchResult,
  type Results,
  type TeamLineup,
} from '../src/domain/groupStage.ts';
import {
  INDIVIDUAL_ONLY,
  isPair,
  isTeam,
  participantName,
  rankingOf,
  sortByRanking,
  type Gender,
  type Pair,
  type Player,
  type Team,
} from '../src/domain/players.ts';
import {
  chosenProblem,
  doublesProblem,
  encounterGames,
  encounterPlayers,
  lettersOf,
  lineupProblem,
  teamNames,
  teamProblem,
  teamsFromLabels,
  type LabeledTeamPlayer,
} from '../src/domain/teams.ts';

const player = (
  id: string,
  ranking: number | null = null,
  delegation = 'ANTIOQUIA',
  gender: Gender | null = 'M',
): Player => ({
  id,
  bib: Number(id.replace(/\D/g, '')) || 1,
  name: `Jugador ${id}`,
  delegation,
  delegationCode: null,
  ranking,
  gender,
  category: 'Mayores',
  modalities: { ...INDIVIDUAL_ONLY },
});

const team = (id: string, members: Player[], name = `Equipo ${id}`): Team => ({
  id,
  modality: 'Equipos',
  category: 'Mayores',
  label: null,
  name,
  members,
});

/** A match won by `winner`, `loserSets` sets to the loser (11-5 / 5-11 each set). */
function game(winner: 0 | 1, loserSets = 0): GameResult {
  const won: [number, number] = winner === 0 ? [11, 5] : [5, 11];
  const lost: [number, number] = winner === 0 ? [5, 11] : [11, 5];
  return { sets: [...Array.from({ length: loserSets }, () => lost), won, won, won] };
}

/** An encounter whose matches are won, in order, by `winners`. */
const encounter = (winners: (0 | 1)[], loserSets = 0): MatchResult => ({
  sets: [],
  games: winners.map((winner) => game(winner, loserSets)),
});

describe('Participantes: equipos', () => {
  const members = [player('p1', 100), player('p2', 300), player('p3', 50), player('p4', 200)];
  const t = team('t1', members, 'ANTIOQUIA');

  it('un equipo no es una pareja; su nombre es el del equipo', () => {
    assert.equal(isTeam(t), true);
    assert.equal(isPair(t), false);
    const pair: Pair = {
      id: 'x',
      modality: 'Dobles',
      category: 'Mayores',
      label: null,
      members: [player('p1'), player('p2')],
    };
    assert.equal(isPair(pair), true);
    assert.equal(isTeam(pair), false);
    assert.equal(participantName(t), 'ANTIOQUIA');
  });

  it('su ranking es la suma de los 3 mejores (2 en Corbillon)', () => {
    assert.equal(rankingOf(t), 300 + 200 + 100);
    assert.equal(rankingOf(t, 2), 300 + 200);
    assert.equal(rankingOf(team('t0', [player('p9')])), null);
    const weak = team('t2', [player('p5', 400), player('p6', 1), player('p7', 1)]);
    assert.deepEqual(
      sortByRanking([weak, t]).map(({ id }) => id),
      ['t1', 't2'],
    );
  });
});

describe('Equipos: quién puede formar uno', () => {
  const men = [player('p1'), player('p2'), player('p3'), player('p4'), player('p5')];

  it('olímpica: de 3 a 4 jugadores; Corbillon: de 2 a 4', () => {
    assert.equal(teamProblem('olimpico', men.slice(0, 3)), null);
    assert.equal(teamProblem('olimpico', men.slice(0, 4)), null);
    assert.match(teamProblem('olimpico', men.slice(0, 2)) ?? '', /de 3 a 4/);
    assert.match(teamProblem('olimpico-modificado', men) ?? '', /de 3 a 4/);
    assert.equal(teamProblem('corbillon', men.slice(0, 2)), null);
    assert.match(teamProblem('corbillon', men.slice(0, 1)) ?? '', /de 2 a 4/);
  });

  it('todos del mismo género, y con género', () => {
    const woman = player('p9', null, 'ANTIOQUIA', 'F');
    assert.match(teamProblem('corbillon', [men[0], woman]) ?? '', /no hay equipos mixtos/);
    const unknown = player('p8', null, 'ANTIOQUIA', null);
    assert.match(teamProblem('corbillon', [men[0], unknown]) ?? '', /falta el género/);
  });
});

describe('Equipos: formados por la columna TEAM', () => {
  const row = (
    name: string,
    label: string,
    delegation = 'ANTIOQUIA',
    gender: Gender = 'M',
    category = 'Mayores',
  ): LabeledTeamPlayer<string> => ({ item: name, name, delegation, gender, category, label });

  it('misma delegación, categoría y código forman un equipo', () => {
    const { teams, warnings } = teamsFromLabels('olimpico', [
      row('Ana', '101'),
      row('Beto', '101'),
      row('Ciro', '101'),
      row('Dani', '102', 'CALDAS'),
      row('Eli', '102', 'CALDAS'),
      row('Fito', '102', 'CALDAS'),
      row('Gus', '102', 'CALDAS'),
    ]);
    assert.deepEqual(warnings, []);
    assert.deepEqual(
      teams.map(({ label, members }) => [label, members]),
      [
        ['101', ['Ana', 'Beto', 'Ciro']],
        ['102', ['Dani', 'Eli', 'Fito', 'Gus']],
      ],
    );
  });

  it('un código que no alcanza (o mezcla géneros) no forma equipo: avisa', () => {
    const { teams, warnings } = teamsFromLabels('olimpico', [
      row('Ana', '101'),
      row('Beto', '101'),
      row('Ciro', '103', 'CALDAS', 'M'),
      row('Dora', '103', 'CALDAS', 'F'),
      row('Eva', '103', 'CALDAS', 'F'),
    ]);
    assert.deepEqual(teams, []);
    assert.equal(warnings.length, 2);
    assert.match(warnings[0] ?? '', /Equipo 101 de ANTIOQUIA \(Mayores: Ana, Beto\).*de 3 a 4/);
    assert.match(warnings[1] ?? '', /no hay equipos mixtos/);
  });

  it('en Corbillon bastan 2', () => {
    const { teams } = teamsFromLabels('corbillon', [row('Ana', '101'), row('Beto', '101')]);
    assert.equal(teams.length, 1);
  });
});

describe('Equipos: nombres', () => {
  it('el de la delegación, numerado si hay más de uno en la competencia', () => {
    const names = teamNames([
      { id: 'b', label: '102', members: [player('p1', null, 'ANTIOQUIA')] },
      { id: 'a', label: '101', members: [player('p2', null, 'Antioquia')] },
      { id: 'c', label: '201', members: [player('p3', null, 'CALDAS')] },
      {
        id: 'd',
        label: null,
        members: [player('p4', null, 'CALDAS'), player('p5', null, 'RISARALDA')],
      },
      { id: 'e', label: '9', members: [player('p6', null, 'Independiente')] },
    ]);
    assert.deepEqual(Object.fromEntries(names), {
      a: 'Antioquia',
      b: 'ANTIOQUIA 2',
      c: 'CALDAS',
      d: 'CALDAS / RISARALDA',
      e: 'Equipo 9',
    });
  });
});

describe('Encuentro: quién juega cada partido', () => {
  const lineup = (
    doubles: TeamLineup['doubles'] = [null, null],
    chosen: TeamLineup['chosen'] = [null, null],
  ): TeamLineup => ({
    abc: 0,
    players: [
      ['a', 'b', 'c'],
      ['x', 'y', 'z'],
    ],
    doubles,
    chosen,
  });

  it('olímpica: A–X, B–Y, dobles, A o B–Z, C–X o Y', () => {
    assert.deepEqual(
      encounterGames('olimpico').map(({ labels }) => labels.join(' vs ')),
      ['A vs X', 'B vs Y', 'C / A o B vs Z / X o Y', 'A o B vs Z', 'C vs X o Y'],
    );
    // Until the referee tells the doubles and «A o B» / «X o Y», those aren't known.
    assert.deepEqual(encounterPlayers('olimpico', lineup()), [
      [['a'], ['x']],
      [['b'], ['y']],
      [null, null],
      [null, ['z']],
      [['c'], null],
    ]);
    // The doubles don't decide matches 4 and 5: the referee does (here A played both).
    assert.deepEqual(
      encounterPlayers(
        'olimpico',
        lineup(
          [
            ['c', 'a'],
            ['z', 'y'],
          ],
          ['a', 'x'],
        ),
      ),
      [
        [['a'], ['x']],
        [['b'], ['y']],
        [
          ['c', 'a'],
          ['z', 'y'],
        ],
        [['a'], ['z']],
        [['c'], ['x']],
      ],
    );
    // Match 4 can be known before the doubles.
    assert.deepEqual(encounterPlayers('olimpico', lineup([null, null], ['b', null]))[3], [
      ['b'],
      ['z'],
    ]);
  });

  it('el sorteo dice qué equipo es ABC: si es el segundo, el primero juega con X, Y, Z', () => {
    assert.deepEqual(
      encounterGames('olimpico', 1).map(({ labels }) => labels.join(' vs ')),
      ['X vs A', 'Y vs B', 'Z / X o Y vs C / A o B', 'Z vs A o B', 'X o Y vs C'],
    );
    // The first team of the match (XYZ) handed x, y, z in order; the second (ABC) a, b, c.
    const swapped: TeamLineup = {
      abc: 1,
      players: [
        ['x', 'y', 'z'],
        ['a', 'b', 'c'],
      ],
      doubles: [
        ['z', 'y'],
        ['c', 'a'],
      ],
      chosen: ['x', 'b'],
    };
    assert.deepEqual(encounterPlayers('olimpico', swapped), [
      [['x'], ['a']],
      [['y'], ['b']],
      [
        ['z', 'y'],
        ['c', 'a'],
      ],
      [['z'], ['b']],
      [['x'], ['c']],
    ]);
    assert.equal(lettersOf(0, 1), 1);
    assert.equal(lettersOf(1, 1), 0);
    assert.equal(lettersOf(1, null), 1);
  });

  it('olímpica: «A o B» / «X o Y» es A o B (X o Y) de la alineación', () => {
    assert.equal(chosenProblem('olimpico', 0, ['a', 'b', 'c'], 'b'), null);
    assert.equal(chosenProblem('olimpico', 1, ['x', 'y', 'z'], 'x'), null);
    assert.match(chosenProblem('olimpico', 0, ['a', 'b', 'c'], 'c') ?? '', /A o B/);
    assert.match(chosenProblem('olimpico', 1, ['x', 'y', 'z'], 'q') ?? '', /X o Y/);
    assert.match(chosenProblem('corbillon', 0, ['a', 'b'], 'a') ?? '', /solo en la copa olímpica/);
  });

  it('olímpica modificada: dobles primero, luego A–X, B–Y, A–Y, B–X', () => {
    assert.deepEqual(
      encounterGames('olimpico-modificado').map(({ labels }) => labels.join(' vs ')),
      ['C / A o B vs Z / X o Y', 'A vs X', 'B vs Y', 'A vs Y', 'B vs X'],
    );
    assert.deepEqual(encounterPlayers('olimpico-modificado', lineup()).slice(3), [
      [['a'], ['y']],
      [['b'], ['x']],
    ]);
  });

  it('Corbillon: A–X, B–Y, dobles, A–Y, B–X', () => {
    assert.deepEqual(
      encounterGames('corbillon').map(({ labels, doubles }) => [labels.join(' vs '), doubles]),
      [
        ['A vs X', false],
        ['B vs Y', false],
        ['Dobles vs Dobles', true],
        ['A vs Y', false],
        ['B vs X', false],
      ],
    );
    const corbillon: TeamLineup = {
      abc: 0,
      players: [
        ['a', 'b'],
        ['x', 'y'],
      ],
      doubles: [
        ['c', 'd'],
        ['x', 'y'],
      ],
      chosen: [null, null],
    };
    assert.deepEqual(encounterPlayers('corbillon', corbillon)[2], [
      ['c', 'd'],
      ['x', 'y'],
    ]);
  });

  it('valida la alineación y los dobles', () => {
    const team4 = ['a', 'b', 'c', 'd'];
    assert.equal(lineupProblem('olimpico', team4, ['d', 'b', 'c']), null);
    assert.match(lineupProblem('olimpico', team4, ['a', 'b']) ?? '', /3 jugadores \(A, B, C\)/);
    assert.match(lineupProblem('olimpico', team4, ['a', 'b', 'q']) ?? '', /no es del equipo/);
    assert.match(lineupProblem('olimpico', team4, ['a', 'a', 'c']) ?? '', /dos posiciones/);
    assert.match(lineupProblem('corbillon', team4, ['a', 'b', 'c']) ?? '', /2 jugadores \(A, B\)/);

    const abc = ['a', 'b', 'c'];
    assert.equal(doublesProblem('olimpico', team4, abc, ['c', 'b']), null);
    assert.match(doublesProblem('olimpico', team4, abc, ['a', 'b']) ?? '', /C con A o con B/);
    assert.match(doublesProblem('olimpico', team4, abc, ['c', 'd']) ?? '', /C con A o con B/);
    assert.match(doublesProblem('olimpico', team4, abc, ['c', 'c']) ?? '', /dos jugadores/);
    assert.equal(doublesProblem('corbillon', team4, ['a', 'b'], ['c', 'd']), null);
    assert.match(doublesProblem('corbillon', team4, ['a', 'b'], ['c', 'q']) ?? '', /no es del/);
  });
});

describe('Encuentro: resultado', () => {
  it('lo gana el primero que gana 3 partidos; lo que siga no cuenta', () => {
    const summary = summarizeMatch(encounter([0, 1, 0, 0, 1]));
    assert.equal(summary.finished, true);
    assert.equal(summary.winner, 0);
    assert.deepEqual(summary.sets, [3, 1]);
    assert.deepEqual(summary.subSets, [9, 3]);
    assert.equal(summary.decidedSets, 4);
  });

  it('a medias: empezado, sin ganador', () => {
    const summary = summarizeMatch(encounter([1, 0]));
    assert.equal(summary.started, true);
    assert.equal(summary.finished, false);
    assert.equal(summary.winner, null);
    assert.deepEqual(summary.sets, [1, 1]);
  });

  it('solo con la alineación no hay resultado todavía', () => {
    const summary = summarizeMatch({
      sets: [],
      lineup: {
        abc: 0,
        players: [['a', 'b', 'c'], null],
        doubles: [null, null],
        chosen: [null, null],
      },
    });
    assert.equal(summary.started, false);
    assert.deepEqual(summary.sets, [0, 0]);
  });

  it('W.O. de un equipo: pierde 3-0, cada partido como W.O.', () => {
    const summary = summarizeMatch({ sets: [], games: [], walkover: 1 });
    assert.equal(summary.winner, 0);
    assert.equal(summary.walkover, true);
    assert.deepEqual(summary.sets, [3, 0]);
    assert.deepEqual(summary.subSets, [9, 0]);
    assert.deepEqual(summary.points, [99, 0]);
  });

  it('un partido por W.O. cuenta como ganado', () => {
    const summary = summarizeMatch({
      sets: [],
      games: [game(0), { sets: [], walkover: 0 }, game(0), game(0)],
    });
    assert.deepEqual(summary.sets, [3, 1]);
  });
});

describe('Equipos en grupos', () => {
  const t1 = team('t1', [player('p1', 30)]);
  const t2 = team('t2', [player('p2', 20)]);
  const t3 = team('t3', [player('p3', 10)]);
  const group: Group<Team> = { name: '1', players: [t1, t2, t3] };

  it('empatados en puntos y en partidos: desempata por sets de sus partidos', () => {
    // Order of 3: 1-3, 1-2, 2-3. Each team wins one encounter 3-2.
    const results: Results = {
      '0-0': encounter([0, 0, 1, 1, 0]), // t1 beats t3, all 3-0: sets 9-6
      '0-1': encounter([1, 1, 0, 0, 1]), // t2 beats t1, all 3-0: t1 6-9
      '0-2': encounter([1, 1, 0, 0, 1], 2), // t3 beats t2, all 3-2: t2 12-13
    };
    const table = computeGroupTable(group, 0, results);
    const byPosition = table.rows.toSorted((a, b) => a.position - b.position);
    assert.deepEqual(
      byPosition.map(({ player: { id }, points, setsFor, setsAgainst }) => [
        id,
        points,
        setsFor,
        setsAgainst,
      ]),
      [
        ['t2', 3, 5, 5],
        ['t1', 3, 5, 5],
        ['t3', 3, 5, 5],
      ],
    );
    assert.deepEqual(
      byPosition.map(({ subSetsFor, subSetsAgainst }) => [subSetsFor, subSetsAgainst]),
      [
        [21, 19],
        [15, 15],
        [19, 21],
      ],
    );
    assert.equal(table.ties[0]?.decidedBy, 'subSets');
  });

  it('el sorteo siembra por ranking de equipo y separa delegaciones', () => {
    // The snake would put c2 with c1 and a2 with a1: they trade places.
    const teams = [
      team('a1', [player('x1', 400, 'ANTIOQUIA')]),
      team('c1', [player('x2', 300, 'CALDAS')]),
      team('c2', [player('x3', 200, 'CALDAS')]),
      team('a2', [player('x4', 100, 'ANTIOQUIA')]),
    ];
    const groups = drawGroups(teams, 2, () => 0.5);
    assert.deepEqual(
      groups.map((drawn) => drawn.players.map(({ id }) => id)),
      [
        ['a1', 'c2'],
        ['c1', 'a2'],
      ],
    );
    assert.deepEqual(groups.map(delegationClashes), [[], []]);
  });
});

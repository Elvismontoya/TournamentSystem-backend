// Teams (Equipos) through the API: formed by the leagues' registration files or by hand,
// changed and dissolved; their groups; and each encounter, with the lineup and doubles
// the captains hand in and its five matches, kept in the database. Run with: npm test

import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import { startTestApp, testDatabase } from './testApp.ts';

const OWNER = { name: 'Ana', email: 'ana@club.test', password: 'clave-de-ana' };

let api = '';
let auth = '';
let close: () => Promise<void> = () => Promise.resolve();

before(async () => {
  process.env.ACCOUNTS = JSON.stringify([OWNER]);
  const database = await testDatabase();
  const app = await startTestApp(database);
  api = app.api;
  close = async () => {
    await app.stop();
    await database.close();
  };
  const response = await fetch(`${api}/sesion`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(OWNER),
  });
  auth = `Bearer ${((await response.json()) as { token: string }).token}`;
});
after(async () => {
  await close();
});

async function request(method: string, path: string, data?: unknown) {
  const response = await fetch(`${api}/torneos${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: auth },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  return { status: response.status, data: (await response.json()) as Record<string, unknown> };
}

interface PlayerData {
  id: string;
  name: string;
  modalities: { individual: boolean };
}
interface TeamData {
  id: string;
  name: string;
  category: string;
  members: PlayerData[];
}
interface SummaryData {
  sets: [number, number];
  finished: boolean;
  winner: 0 | 1 | null;
}
interface EncounterData {
  system: string;
  lineup: {
    abc: 0 | 1 | null;
    players: [string[] | null, string[] | null];
    doubles: [string[] | null, string[] | null];
    chosen: [string | null, string | null];
  };
  games: {
    labels: [string, string];
    players: [string[] | null, string[] | null];
    summary: SummaryData;
    skipped: boolean;
    cards: [{ card: string }[], { card: string }[]];
  }[];
}
interface MatchData {
  players: [number, number];
  summary: SummaryData;
  encounter: EncounterData | null;
}
interface KnockoutMatchData {
  entrants: [{ kind: string; player?: TeamData }, { kind: string; player?: TeamData }];
  summary: SummaryData;
  encounter: EncounterData | null;
}
interface CategoryData {
  name: string;
  registered: number;
  teams: TeamData[];
  groupStage: {
    groups: { players: TeamData[]; matches: MatchData[]; complete: boolean }[];
  } | null;
  knockout: { rounds: KnockoutMatchData[][]; champion: TeamData | null } | null;
  finished: boolean;
}
interface ViewData {
  settings: { teamSystem: string; teamSystemLocked: boolean };
  players: PlayerData[];
  teams: TeamData[];
  categories: CategoryData[];
}

const settings = {
  name: 'Nacional por equipos',
  sport: 'Tenis de mesa',
  format: 'Grupos + eliminación',
  modalities: ['Individual', 'Equipos'],
  categories: ['U15'],
  divisions: ['Masculino', 'Femenino'],
  startDate: '2026-12-05',
  endDate: null,
  location: '',
  tables: 4,
  defaultGroupSize: 3,
  seeded: true,
  setsPerMatch: 5,
  knockoutSetsPerMatch: 5,
  pointsWin: 2,
  pointsLoss: 1,
  pointsWalkover: 0,
};

const id = '/nacional-por-equipos';
const key = 'Equipos · U15 · Masculino';
const stage = `${id}/categorias/${encodeURIComponent(key)}`;

const competition = (view: ViewData) => {
  const found = view.categories.find((entry) => entry.name === key);
  assert.ok(found, `no está la competencia ${key}`);
  return found;
};
const teamNamed = (view: ViewData, name: string) => {
  const found = view.teams.find((team) => team.name === name);
  assert.ok(found, `no está el equipo ${name}`);
  return found;
};
const playerNamed = (view: ViewData, name: string) => {
  const found = view.players.find((player) => player.name === name);
  assert.ok(found, `${name} no está inscrito`);
  return found;
};
const ids = (team: TeamData) => team.members.map((member) => member.id);

describe('Equipos', () => {
  let view: ViewData;

  it('las planillas de las ligas forman los equipos (nombrados por su liga)', async () => {
    assert.equal((await request('POST', '', settings)).status, 201);
    // One file per league: its players (numbers of that file) and its teams.
    const league = (name: string, players: [string, number][], teams: number[][]) => ({
      name: `${name}.xlsx`,
      players: players.map(([player, ranking], index) => ({
        ref: index + 1,
        row: index + 2,
        document: null,
        name: player,
        league: name,
        code: null,
        gender: 'M',
        ranking,
        category: 'U15',
      })),
      entries: teams.map((refs, index) => ({
        competition: key,
        refs,
        where: `equipo ${String(index + 1)}`,
      })),
    });
    const antioquia = league(
      'ANTIOQUIA',
      [
        ['A1', 900],
        ['A2', 800],
        ['A3', 700],
        ['A4', 600],
        ['A5', 500],
        ['A6', 400],
      ],
      [
        [1, 2, 3],
        [4, 5, 6],
      ],
    );
    // A1 plays individual too.
    antioquia.entries.push({ competition: 'U15 · Masculino', refs: [1], where: 'individual' });
    const files = [
      antioquia,
      league(
        'CALDAS',
        [
          ['C1', 850],
          ['C2', 750],
          ['C3', 650],
          ['C4', 100],
        ],
        [[1, 2, 3, 4]],
      ),
      league(
        'BOGOTÁ',
        [
          ['B1', 300],
          ['B2', 200],
          ['B3', 100],
        ],
        [[1, 2, 3]],
      ),
      league(
        'META',
        [
          ['M1', 90],
          ['M2', 80],
          ['M3', 70],
        ],
        [[1, 2, 3]],
      ),
      league(
        'VALLE',
        [
          ['V1', 60],
          ['V2', 50],
          ['V3', 40],
        ],
        [[1, 2, 3]],
      ),
    ];
    const url = `${id}/participantes/planilla`;
    const preview = await request('POST', url, { files, dryRun: true });
    assert.deepEqual(preview.data.errors, []);
    assert.equal(preview.data.teams, 6);
    // Too few for the Olympic system, or men and women together: refused, saying where.
    const wrong = league(
      'RISARALDA',
      [
        ['R1', 30],
        ['R2', 20],
      ],
      [[1, 2]],
    );
    const refused = await request('POST', url, { files: [wrong], dryRun: true });
    assert.match((refused.data.errors as string[]).join(' '), /equipo 1: .*de 3 a 4 jugadores/);

    const imported = await request('POST', url, { files });
    assert.equal(imported.status, 201);
    // Players of teams only are registered too (without individual).
    let current = (imported.data as { view: ViewData }).view;
    assert.equal(playerNamed(current, 'A2').modalities.individual, false);
    assert.equal(playerNamed(current, 'A1').modalities.individual, true);
    // Players in no team yet, for the teams by hand.
    for (const [name, gender] of [
      ['R1', 'M'],
      ['R2', 'M'],
      ['F1', 'F'],
      ['F2', 'F'],
      ['F3', 'M'],
    ] as const) {
      const added = await request('POST', `${id}/participantes`, {
        name,
        delegation: name.startsWith('R') ? 'RISARALDA' : 'ANTIOQUIA',
        gender,
        category: 'U15',
        ranking: 10,
        individual: false,
      });
      assert.equal(added.status, 201);
      current = (added.data as { view: ViewData }).view;
    }
    view = current;
    assert.equal(view.players.length, 24);
    // Named by their delegation, numbered when it has more than one.
    assert.deepEqual(view.teams.map((team) => team.name).toSorted(), [
      'ANTIOQUIA',
      'ANTIOQUIA 2',
      'BOGOTÁ',
      'CALDAS',
      'META',
      'VALLE',
    ]);
    assert.deepEqual(
      teamNamed(view, 'CALDAS').members.map((member) => member.name),
      ['C1', 'C2', 'C3', 'C4'],
    );
    assert.equal(competition(view).registered, 6);
    // Teams are men's or women's: no Mixto competition.
    assert.ok(view.categories.some((entry) => entry.name === 'Equipos · U15 · Femenino'));
  });

  it('equipos a mano: se forman, se cambian y se disuelven con sus reglas', async () => {
    const [r1, r2, f1, f2, f3] = ['R1', 'R2', 'F1', 'F2', 'F3'].map(
      (name) => playerNamed(view, name).id,
    );
    // Two players are too few in the Olympic system; men and women don't mix.
    assert.equal((await request('POST', `${id}/equipos`, { playerIds: [r1, r2] })).status, 400);
    const mixed = await request('POST', `${id}/equipos`, { playerIds: [f1, f2, f3] });
    assert.equal(mixed.status, 400);
    assert.match(String(mixed.data.error), /no hay equipos mixtos/);
    // A player plays in one team only.
    const a1 = playerNamed(view, 'A1').id;
    const taken = await request('POST', `${id}/equipos`, { playerIds: [r1, r2, a1] });
    assert.equal(taken.status, 409);
    assert.match(String(taken.data.error), /A1 ya juega en el equipo ANTIOQUIA/);

    // In Corbillon two are enough; back to Olympic, that team no longer fits.
    const corbillon = await request('PUT', `${id}/configuracion`, {
      ...settings,
      teamSystem: 'corbillon',
    });
    assert.equal(corbillon.status, 200);
    const added = await request('POST', `${id}/equipos`, { playerIds: [r1, r2] });
    assert.equal(added.status, 201);
    const team = (added.data as { added: TeamData }).added;
    const back = await request('PUT', `${id}/configuracion`, {
      ...settings,
      teamSystem: 'olimpico',
    });
    assert.equal(back.status, 409);
    assert.match(String(back.data.error), /RISARALDA/);
    assert.equal(
      (await request('PUT', `${id}/configuracion`, { ...settings, teamSystem: 'x' })).status,
      400,
    );
    // Dissolved, the Olympic system can come back.
    assert.equal((await request('DELETE', `${id}/equipos/${team.id}`)).status, 200);
    const olympic = await request('PUT', `${id}/configuracion`, settings);
    assert.equal(olympic.status, 200);
    // Left out, the system is kept.
    assert.equal((olympic.data as unknown as ViewData).settings.teamSystem, 'corbillon');
    const restored = await request('PUT', `${id}/configuracion`, {
      ...settings,
      teamSystem: 'olimpico',
    });
    view = restored.data as unknown as ViewData;
    assert.equal(view.settings.teamSystem, 'olimpico');

    // A replacement: R1 takes the place of A3 in ANTIOQUIA.
    const antioquia = teamNamed(view, 'ANTIOQUIA');
    const replaced = await request('PUT', `${id}/equipos/${antioquia.id}`, {
      playerIds: [...ids(antioquia).slice(0, 2), r1],
    });
    assert.equal(replaced.status, 200);
    view = replaced.data as unknown as ViewData;
    const changed = view.teams.find((entry) => entry.id === antioquia.id);
    assert.deepEqual(
      changed?.members.map((member) => member.name),
      ['A1', 'A2', 'R1'],
    );
    // R1 is RISARALDA: the team is named after both delegations, and the other ANTIOQUIA team
    // no longer needs a number.
    assert.equal(changed.name, 'ANTIOQUIA / RISARALDA');
    assert.ok(view.teams.some((entry) => entry.name === 'ANTIOQUIA' && entry.id !== antioquia.id));
    // Undone.
    const undone = await request('PUT', `${id}/equipos/${antioquia.id}`, {
      playerIds: ids(antioquia),
    });
    view = undone.data as unknown as ViewData;
    assert.deepEqual(
      teamNamed(view, 'ANTIOQUIA').members.map((member) => member.name),
      ['A1', 'A2', 'A3'],
    );
    assert.ok(view.teams.some((entry) => entry.name === 'ANTIOQUIA 2'));

    // Removing a player leaves the team with fewer: under the minimum, it is dissolved.
    const bogota = teamNamed(view, 'BOGOTÁ');
    const removed = await request('DELETE', `${id}/participantes/${playerNamed(view, 'B3').id}`);
    view = removed.data as unknown as ViewData;
    assert.ok(!view.teams.some((entry) => entry.id === bogota.id));
    // By hand, with a new player.
    const b4 = await request('POST', `${id}/participantes`, {
      name: 'B4',
      delegation: 'BOGOTÁ',
      gender: 'M',
      category: 'U15',
      ranking: 100,
      individual: false,
    });
    assert.equal(b4.status, 201);
    view = (b4.data as { view: ViewData }).view;
    const [b1, b2, b4Id] = ['B1', 'B2', 'B4'].map((name) => playerNamed(view, name).id);
    const made = await request('POST', `${id}/equipos`, { playerIds: [b1, b2, b4Id] });
    assert.equal(made.status, 201);
    view = (made.data as { view: ViewData }).view;
    assert.deepEqual(
      teamNamed(view, 'BOGOTÁ').members.map((member) => member.name),
      ['B1', 'B2', 'B4'],
    );
  });

  it('los equipos se sortean en grupos como en individual, y el sistema queda fijo', async () => {
    const drawn = await request('POST', `${stage}/grupos/sorteo`, { groupSize: 3 });
    assert.equal(drawn.status, 200);
    view = drawn.data as unknown as ViewData;
    const groups = competition(view).groupStage?.groups ?? [];
    assert.equal(groups.length, 2);
    // Seeds head their groups: ANTIOQUIA (900+800+700) and CALDAS (850+750+650).
    assert.deepEqual(groups.map((group) => group.players[0]?.name).toSorted(), [
      'ANTIOQUIA',
      'CALDAS',
    ]);
    // The two ANTIOQUIA teams are apart.
    for (const group of groups) {
      assert.ok(group.players.filter((team) => team.name.startsWith('ANTIOQUIA')).length <= 1);
    }
    assert.equal(view.settings.teamSystemLocked, true);
    const change = await request('PUT', `${id}/configuracion`, {
      ...settings,
      teamSystem: 'corbillon',
    });
    assert.equal(change.status, 409);
    // A team in its groups can't be dissolved, nor lose a player.
    const antioquia = teamNamed(view, 'ANTIOQUIA');
    assert.equal((await request('DELETE', `${id}/equipos/${antioquia.id}`)).status, 409);
    const a2 = playerNamed(view, 'A2').id;
    assert.equal((await request('DELETE', `${id}/participantes/${a2}`)).status, 409);
  });

  it('la programación de equipos va por encuentro, nunca por grupo completo', async () => {
    const grid = `${stage}/programacion/grilla`;
    const withCell = (cell: Record<string, unknown>) => ({
      program: {
        days: [
          {
            id: 'd1',
            date: '2026-12-05',
            rows: [
              {
                id: 'r1',
                start: '08:00',
                end: '10:00',
                pause: null,
                cells: { '1': { competition: key, groupIndex: 0, ...cell } },
              },
            ],
          },
        ],
      },
    });
    const whole = await request('PUT', grid, withCell({ kind: 'group' }));
    assert.equal(whole.status, 400);
    assert.match(String(whole.data.error), /por encuentro/);
    const one = await request('PUT', grid, withCell({ kind: 'match', matchIndex: 0 }));
    assert.equal(one.status, 200);
    // An encounter lasts 2 hours by default.
    assert.equal((one.data.program as { minutes: { encounter: number } }).minutes.encounter, 120);
    const cleared = await request('PUT', grid, { program: { days: [] } });
    assert.equal(cleared.status, 200);
  });

  it('un encuentro: alineación, dobles y sus partidos hasta que un equipo gana 3', async () => {
    const target = { phase: 'groups', groupIndex: 0, matchIndex: 0 };
    const match = competition(view).groupStage?.groups[0]?.matches[0];
    const group = competition(view).groupStage?.groups[0];
    assert.ok(match && group);
    const home = group.players.at(match.players[0]);
    const away = group.players.at(match.players[1]);
    assert.ok(home && away);
    // Olympic: A–X, B–Y, doubles, A or B–Z, C–X or Y.
    assert.deepEqual(
      match.encounter?.games.map((game) => game.labels.join(' – ')),
      ['A – X', 'B – Y', 'C / A o B – Z / X o Y', 'A o B – Z', 'C – X o Y'],
    );

    // Entered match by match, not as one match.
    const single = await request('PUT', `${stage}/grupos/0/partidos/0/sets/0`, {
      side: 0,
      value: 11,
    });
    assert.equal(single.status, 409);
    // Nobody to play yet.
    const early = await request('PUT', `${stage}/encuentros/partidos/0/sets/0`, {
      ...target,
      side: 0,
      value: 11,
    });
    assert.equal(early.status, 409);

    const [a, b, c] = ids(home);
    const [x, y, z] = ids(away);
    assert.ok(a && b && c && x && y && z);
    const lineup = (side: number, players: string[] | null) =>
      request('PUT', `${stage}/encuentros/alineacion`, { ...target, side, players });
    // First the toss: which team is ABC (here the first one).
    const toss = (abc: unknown) => request('PUT', `${stage}/encuentros/sorteo`, { ...target, abc });
    const noToss = await lineup(0, [a, b, c]);
    assert.equal(noToss.status, 409);
    assert.match(String(noToss.data.error), /sorteo/);
    assert.equal((await toss(2)).status, 400);
    assert.equal((await toss(0)).status, 200);
    assert.equal((await lineup(0, [a, b])).status, 400);
    assert.equal((await lineup(0, [a, b, x])).status, 400);
    assert.equal((await lineup(0, [a, b, c])).status, 200);
    assert.equal((await lineup(1, [x, y, z])).status, 200);

    const set = (game: number, setIndex: number, side: number, value: number) =>
      request('PUT', `${stage}/encuentros/partidos/${String(game)}/sets/${String(setIndex)}`, {
        ...target,
        side,
        value,
      });
    // The home team wins match 1 (A–X) 3-0.
    for (const setIndex of [0, 1, 2]) {
      assert.equal((await set(0, setIndex, 0, 11)).status, 200);
      assert.equal((await set(0, setIndex, 1, 5)).status, 200);
    }
    // Match 2 (B–Y): the away player doesn't show up.
    const walkover = await request('PUT', `${stage}/encuentros/partidos/1/wo`, {
      ...target,
      absent: 1,
    });
    assert.equal(walkover.status, 200);
    // The doubles need each team's pair: C with A or B.
    assert.equal((await set(2, 0, 0, 11)).status, 409);
    const doubles = (side: number, players: string[] | null) =>
      request('PUT', `${stage}/encuentros/dobles`, { ...target, side, players });
    assert.equal((await doubles(0, [a, b])).status, 400);
    assert.equal((await doubles(0, [c, a])).status, 200);
    assert.equal((await doubles(1, [z, y])).status, 200);
    // «A o B» (match 4) and «X o Y» (match 5): the referee enters them, A or B (X or Y) of the
    // lineup, even one who played the doubles.
    const chosen = (side: number, player: string | null) =>
      request('PUT', `${stage}/encuentros/eleccion`, { ...target, side, player });
    assert.equal((await set(3, 0, 0, 11)).status, 409);
    assert.equal((await chosen(0, c)).status, 400);
    assert.equal((await chosen(0, a)).status, 200);
    assert.equal((await chosen(1, x)).status, 200);
    // With results, neither the toss nor who played them change.
    const retoss = await toss(1);
    assert.equal(retoss.status, 409);
    assert.match(String(retoss.data.error), /cambiar el sorteo/);
    // A match with results keeps its players: A and B can't swap now.
    const swap = await lineup(0, [b, a, c]);
    assert.equal(swap.status, 409);
    assert.match(String(swap.data.error), /partido 1 ya tiene resultados/);

    // Cards in an encounter are given in one of its matches.
    const cardsUrl = `${stage}/tarjetas`;
    assert.equal(
      (await request('PUT', cardsUrl, { ...target, side: 0, cards: ['A'] })).status,
      400,
    );
    const card = await request('PUT', cardsUrl, { ...target, side: 0, cards: ['A'], game: 2 });
    assert.equal(card.status, 200);

    // The doubles: 3-1 for the home team, which wins the encounter 3-0.
    for (const [setIndex, points] of [
      [0, [11, 7]],
      [1, [9, 11]],
      [2, [11, 8]],
      [3, [12, 10]],
    ] as const) {
      await set(2, setIndex, 0, points[0]);
      await set(2, setIndex, 1, points[1]);
    }
    const decided = await set(3, 0, 0, 11);
    assert.equal(decided.status, 409);
    assert.match(String(decided.data.error), /ya está decidido/);

    // Read back from the database.
    const read = (await request('GET', id)).data as unknown as ViewData;
    const stored = competition(read).groupStage?.groups[0]?.matches[0];
    assert.ok(stored?.encounter);
    assert.deepEqual(stored.summary.sets, [3, 0]);
    assert.equal(stored.summary.winner, 0);
    assert.deepEqual(stored.encounter.lineup, {
      abc: 0,
      players: [
        [a, b, c],
        [x, y, z],
      ],
      doubles: [
        [c, a],
        [z, y],
      ],
      chosen: [a, x],
    });
    const games = stored.encounter.games;
    assert.deepEqual(
      games.map((game) => game.summary.winner),
      [0, 0, 0, null, null],
    );
    assert.deepEqual(
      games.map((game) => game.skipped),
      [false, false, false, true, true],
    );
    // Match 4 is the one the referee chose (A) against Z; match 5, C against X.
    assert.deepEqual(games[3]?.players, [[a], [z]]);
    assert.deepEqual(games[4]?.players, [[c], [x]]);
    assert.deepEqual(games[2]?.players, [
      [c, a],
      [z, y],
    ]);
    assert.deepEqual(
      games[2]?.cards[0].map((given) => given.card),
      ['A'],
    );
  });

  it('un W.O. de equipo da el encuentro 3-0; con los grupos terminados se sortean las llaves', async () => {
    const groups = competition(view).groupStage?.groups ?? [];
    // Every other encounter: the second team doesn't show up.
    for (const [groupIndex, group] of groups.entries()) {
      for (const [matchIndex] of group.matches.entries()) {
        if (groupIndex === 0 && matchIndex === 0) continue;
        const url = `${stage}/grupos/${String(groupIndex)}/partidos/${String(matchIndex)}/wo`;
        assert.equal((await request('PUT', url, { absent: 1 })).status, 200);
      }
    }
    const read = (await request('GET', id)).data as unknown as ViewData;
    const finished = competition(read).groupStage?.groups ?? [];
    assert.ok(finished.every((group) => group.complete));
    assert.deepEqual(finished[0]?.matches[1]?.summary.sets, [3, 0]);

    const knockout = await request('POST', `${stage}/llaves/sorteo`);
    assert.equal(knockout.status, 200);
    view = knockout.data as unknown as ViewData;
    const semifinal = competition(view).knockout?.rounds[0]?.[0];
    assert.ok(semifinal);
    assert.ok(semifinal.encounter);
    const home = semifinal.entrants[0].player;
    const away = semifinal.entrants[1].player;
    assert.ok(home && away);
    // The lineup of a knockout encounter, by the same routes. The toss made the second team
    // ABC: the first one plays with X, Y, Z.
    const target = { phase: 'knockout', round: 0, matchIndex: 0 };
    const toss = await request('PUT', `${stage}/encuentros/sorteo`, { ...target, abc: 1 });
    assert.equal(toss.status, 200);
    const tossed = (toss.data as unknown as ViewData).categories.find(
      (entry) => entry.name === key,
    );
    assert.deepEqual(
      tossed?.knockout?.rounds[0]?.[0]?.encounter?.games.map((game) => game.labels.join(' – ')),
      ['X – A', 'Y – B', 'Z / X o Y – C / A o B', 'Z – A o B', 'X o Y – C'],
    );
    const lineup = await request('PUT', `${stage}/encuentros/alineacion`, {
      ...target,
      side: 0,
      players: ids(home).slice(0, 3),
    });
    assert.equal(lineup.status, 200);
    const after = (lineup.data as unknown as ViewData).categories.find(
      (entry) => entry.name === key,
    );
    assert.deepEqual(
      after?.knockout?.rounds[0]?.[0]?.encounter?.lineup.players[0],
      ids(home).slice(0, 3),
    );
  });

  it('con 1 equipo es el campeón; con 2 se juega la final directamente, sin grupos', async () => {
    const women = { ...settings, name: 'Copa femenina', divisions: ['Femenino'] };
    assert.equal((await request('POST', '', women)).status, 201);
    const cup = '/copa-femenina';
    const womenKey = 'Equipos · U15 · Femenino';
    const womenStage = `${cup}/categorias/${encodeURIComponent(womenKey)}`;
    // A league's file: three players and their team.
    const fileOf = (league: string, prefix: string, ranking: number) => ({
      name: `${league}.xlsx`,
      players: [1, 2, 3].map((n) => ({
        ref: n,
        row: n + 1,
        document: null,
        name: `${prefix}${String(n)}`,
        league,
        code: null,
        gender: 'F',
        ranking: ranking - n,
        category: 'U15',
      })),
      entries: [{ competition: womenKey, refs: [1, 2, 3], where: 'equipo 1' }],
    });
    const womenOf = (data: unknown) => {
      const found = (data as ViewData).categories.find((entry) => entry.name === womenKey);
      assert.ok(found);
      return found as CategoryData & { direct: boolean; champion: TeamData | null };
    };

    // One team: nobody to play, it is the champion.
    const one = await request('POST', `${cup}/participantes/planilla`, {
      files: [fileOf('ANTIOQUIA', 'W', 900)],
    });
    assert.equal(one.status, 201);
    const alone = womenOf((one.data as { view: unknown }).view);
    assert.equal(alone.direct, true);
    assert.equal(alone.champion?.name, 'ANTIOQUIA');
    assert.equal(alone.finished, true);
    assert.equal((await request('POST', `${womenStage}/llaves/sorteo`)).status, 409);

    // Two teams: no groups, the final directly.
    const two = await request('POST', `${cup}/participantes/planilla`, {
      files: [fileOf('CALDAS', 'K', 800)],
    });
    assert.equal(two.status, 201);
    const pending = womenOf((two.data as { view: unknown }).view);
    assert.equal(pending.direct, true);
    assert.equal(pending.champion, null);
    const groups = await request('POST', `${womenStage}/grupos/sorteo`, { groupSize: 3 });
    assert.equal(groups.status, 409);
    assert.match(String(groups.data.error), /final directamente/);

    const drawn = await request('POST', `${womenStage}/llaves/sorteo`);
    assert.equal(drawn.status, 200);
    // Read back from the database: the final between the two teams, an encounter.
    const read = await request('GET', cup);
    const bracket = womenOf(read.data).knockout;
    assert.ok(bracket);
    assert.equal(bracket.rounds.length, 1);
    const match = bracket.rounds.at(0)?.at(0);
    assert.ok(match?.encounter);
    assert.deepEqual(match.entrants.map((entrant) => entrant.player?.name).toSorted(), [
      'ANTIOQUIA',
      'CALDAS',
    ]);
    // A team in the final can't be dissolved.
    const teams = (read.data as unknown as ViewData).teams;
    const antioquia = teams.find((team) => team.name === 'ANTIOQUIA');
    assert.ok(antioquia);
    const dissolve = await request('DELETE', `${cup}/equipos/${antioquia.id}`);
    assert.equal(dissolve.status, 409);
    assert.match(String(dissolve.data.error), /la final/);

    // The second team doesn't show up: the first is the champion.
    const walkover = await request('PUT', `${womenStage}/llaves/rondas/0/partidos/0/wo`, {
      absent: 1,
    });
    assert.equal(walkover.status, 200);
    const over = womenOf(walkover.data);
    assert.equal(over.champion?.name, match.entrants[0].player?.name);
    assert.equal(over.finished, true);
  });
});

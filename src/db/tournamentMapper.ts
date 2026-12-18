// A tournament between its tables and the object the services work on (models/tournament.ts).
//
// Reading: one query brings every row of the tournament (as JSON) and they are put together
// into the Tournament. Saving: the Tournament is turned into rows again (rowsOf), compared with
// the rows it had when read, and only the difference is written: rows gone are deleted, new
// ones inserted, changed ones updated, one statement per table. Each row keeps its uuid while
// its natural key stays (the 2nd group of «U13 · Femenino», its 3rd match…): `ids`.
//
// What is derived is stored as a copy, recomputed here on every save: the sides, state and
// winner of each match and its Match ID, and the tournament's summary (matches played, over or
// not) that «Mi perfil» adds up. The truth is the draw and the results.

import { randomUUID } from 'node:crypto';
import {
  ENCOUNTER_GAMES,
  isEncounter,
  pairingsFor,
  summarizeMatch,
  type GameResult,
  type Group,
  type MatchResult,
  type Results,
  type SetScore,
  type TeamLineup,
} from '../domain/groupStage.ts';
import type { BracketSlot, Entrant, KnockoutDraw, KnockoutMatch } from '../domain/knockout.ts';
import {
  isPair,
  isTeam,
  nameKey,
  PAIR_MODALITIES,
  TEAM_MODALITY,
  type Gender,
  type Pair,
  type PairModality,
  type Participant,
  type Player,
  type Team,
} from '../domain/players.ts';
import type { TeamSystem } from '../domain/teams.ts';
import { roundOf, splitRounds } from '../domain/groupRounds.ts';
import {
  competitionKey,
  competitionsOf,
  gameCardKey,
  isTeamCompetition,
  nameTeams,
  PLAYED_MODALITIES,
  scheduleKey,
  scopeOf,
  type CategoryStage,
  type Division,
  type PlayedModality,
  type GivenCard,
  type MatchCard,
  type MatchCards,
  type MatchSchedule,
  type ProgramDay,
  type ProgramItem,
  type Tournament,
} from '../models/tournament.ts';
import { knockoutRoundsOf, tournamentSummary } from '../services/tournament.view.ts';
import * as catalog from './catalog.ts';
import type { Sql } from './database.ts';

/* ---------- Rows ---------- */

/** Every table of a tournament, parents first, with its primary key. */
const TABLES = [
  { name: 'torneos', key: ['id'] },
  { name: 'torneo_modalidades', key: ['torneo_id', 'modalidad_id'] },
  { name: 'competencias', key: ['id'] },
  { name: 'delegaciones', key: ['id'] },
  { name: 'inscripciones', key: ['id'] },
  { name: 'inscripcion_categorias', key: ['inscripcion_id', 'categoria_id'] },
  { name: 'parejas', key: ['id'] },
  { name: 'pareja_integrantes', key: ['pareja_id', 'posicion'] },
  { name: 'equipos', key: ['id'] },
  { name: 'equipo_integrantes', key: ['equipo_id', 'posicion'] },
  { name: 'grupos', key: ['id'] },
  { name: 'grupo_integrantes', key: ['grupo_id', 'posicion'] },
  { name: 'cuadros', key: ['competencia_id'] },
  { name: 'cuadro_posiciones', key: ['competencia_id', 'posicion'] },
  { name: 'partidos', key: ['id'] },
  { name: 'sets', key: ['partido_id', 'numero'] },
  { name: 'tarjetas', key: ['partido_id', 'lado', 'orden'] },
  { name: 'encuentro_sorteo', key: ['partido_id'] },
  { name: 'alineaciones', key: ['partido_id', 'lado', 'posicion'] },
  { name: 'alineacion_dobles', key: ['partido_id', 'lado', 'orden'] },
  { name: 'alineacion_eleccion', key: ['partido_id', 'lado'] },
  { name: 'juegos', key: ['partido_id', 'numero'] },
  { name: 'juego_sets', key: ['partido_id', 'juego', 'numero'] },
  { name: 'juego_tarjetas', key: ['partido_id', 'juego', 'lado', 'orden'] },
  { name: 'programa_dias', key: ['id'] },
  { name: 'programa_filas', key: ['id'] },
  { name: 'programa_celdas', key: ['fila_id', 'mesa'] },
] as const;

type TableName = (typeof TABLES)[number]['name'];
type Row = Record<string, unknown>;
/** The rows of each table, by their primary key. */
type Rows = Record<TableName, Map<string, Row>>;

/** What a match has entered, to tell what changed (the audit trail). */
interface MatchRecord {
  result: {
    sets: SetScore[];
    score: unknown;
    walkover: number | null;
    /** Encounters: the lineup and each match. */
    lineup?: TeamLineup | null;
    games?: unknown[];
  } | null;
  schedule: MatchSchedule | null;
  cards: MatchCards | null;
  /** Encounters: the cards of each match (by its number, from 1). */
  gameCards?: Record<string, MatchCards>;
}

interface Snapshot {
  rows: Rows;
  matches: Map<string, MatchRecord>;
}

/** A tournament as read (or just created), with what it had then. */
export interface LoadedTournament {
  /** Its uuid (torneos.id); the Tournament's own id is the slug. */
  id: string;
  tournament: Tournament;
  /** The uuid of each row by its natural key, kept from read to save. */
  ids: Map<string, string>;
  /** Its rows as read or last saved: what a save compares with. */
  snapshot: Snapshot;
}

/** The summary columns of torneos (NULL while not worked out yet). */
interface SummaryColumns {
  partidos_jugados: number | null;
  terminado: boolean | null;
}

/** The summary of the tournament as it is now (tournament.view.ts rules). */
function summaryColumns(tournament: Tournament): SummaryColumns {
  const { played, finished } = tournamentSummary(tournament);
  return { partidos_jugados: played, terminado: finished };
}

function emptyRows(): Rows {
  return Object.fromEntries(TABLES.map(({ name }) => [name, new Map<string, Row>()])) as Rows;
}

/** A tournament not saved yet: everything in it is new. */
export function newLoadedTournament(tournament: Tournament): LoadedTournament {
  return {
    id: randomUUID(),
    tournament,
    ids: new Map(),
    snapshot: { rows: emptyRows(), matches: new Map() },
  };
}

function idFor(ids: Map<string, string>, key: string): string {
  let id = ids.get(key);
  if (id === undefined) {
    id = randomUUID();
    ids.set(key, id);
  }
  return id;
}

/** Match ID of a group match: round by round (the 1st match of every group, then the 2nd…). */
function groupMatchNumber(counts: number[], groupIndex: number, matchIndex: number): number {
  const earlierRounds = counts.reduce((sum, count) => sum + Math.min(count, matchIndex), 0);
  const earlierGroups = counts.slice(0, groupIndex).filter((count) => count > matchIndex).length;
  return earlierRounds + earlierGroups + 1;
}

const sum = (values: number[]) => values.reduce((total, value) => total + value, 0);

/** Cards in one shape (to compare). */
const cardsRecord = (cards: MatchCards): MatchCards => [
  cards[0].map(({ card, reason }) => ({ card, reason })),
  cards[1].map(({ card, reason }) => ({ card, reason })),
];

/** The record of what was entered for a match, in one shape (to compare). */
function matchRecord(
  result: MatchResult | undefined,
  schedule: MatchSchedule | undefined,
  cards: MatchCards | undefined,
  gameCards: (MatchCards | undefined)[],
): MatchRecord {
  const encounter = isEncounter(result);
  const ofGames = Object.fromEntries(
    gameCards.flatMap((given, index) => (given ? [[String(index + 1), cardsRecord(given)]] : [])),
  );
  return {
    result: result
      ? {
          sets: result.sets,
          score: result.score ?? null,
          walkover: result.walkover ?? null,
          ...(encounter
            ? {
                lineup: result.lineup ?? null,
                games: (result.games ?? []).map((game) =>
                  game
                    ? {
                        sets: game.sets,
                        score: game.score ?? null,
                        walkover: game.walkover ?? null,
                      }
                    : null,
                ),
              }
            : {}),
        }
      : null,
    schedule: schedule ? { date: schedule.date, time: schedule.time, table: schedule.table } : null,
    cards: cards ? cardsRecord(cards) : null,
    ...(Object.keys(ofGames).length > 0 ? { gameCards: ofGames } : {}),
  };
}

/**
 * The tournament as rows of every table (and what each match has entered). The summary columns
 * are given: as read when the snapshot is taken, worked out again when saving.
 */
function rowsOf(loaded: LoadedTournament, summary: SummaryColumns): Snapshot {
  const { tournament, ids } = loaded;
  const torneoId = loaded.id;
  const rows = emptyRows();
  const matches = new Map<string, MatchRecord>();
  const put = (table: TableName, row: Row) => {
    const spec = TABLES.find(({ name }) => name === table);
    const key = (spec?.key ?? []).map((column) => String(row[column])).join('|');
    rows[table].set(key, row);
  };

  const { settings } = tournament;
  const rules = settings.groupRules;
  // Names are a copy: always as the teams are now.
  nameTeams(tournament);
  const sportId = catalog.requireId(
    catalog.findSport(settings.sport),
    'un deporte',
    settings.sport,
  );
  const categoryId = (name: string) =>
    catalog.requireId(catalog.findCategory(sportId, name), 'una categoría', name);
  put('torneos', {
    id: torneoId,
    slug: tournament.id,
    organizador_id: tournament.ownerId,
    nombre: tournament.name,
    deporte_id: sportId,
    formato_id: catalog.requireId(
      catalog.findFormat(settings.format),
      'un formato',
      settings.format,
    ),
    fecha_inicio: settings.startDate,
    fecha_fin: settings.endDate,
    lugar: settings.location,
    mesas: settings.tables,
    tamano_grupo: settings.defaultGroupSize,
    clasificados_por_grupo: settings.qualifiersPerGroup,
    sembrado: settings.seeded,
    puntuacion: rules.scoring,
    sets_grupo: rules.setsPerMatch,
    sets_llaves: settings.knockoutSetsPerMatch,
    puntos_set: rules.gamePoints,
    margen_set: rules.winMargin,
    puntos_victoria: rules.points.win,
    puntos_derrota: rules.points.loss,
    puntos_wo: rules.points.walkover,
    tercer_puesto: settings.thirdPlaceMatch,
    minutos_partido: tournament.program.minutes.match,
    minutos_grupo: tournament.program.minutes.group,
    minutos_encuentro: tournament.program.minutes.encounter,
    ramas: settings.divisions,
    sistema_equipos: settings.teamSystem,
    ...summary,
  });
  const modalityId = (name: string) =>
    catalog.requireId(catalog.findModality(name), 'una modalidad', name);
  settings.modalities.forEach((name, index) => {
    put('torneo_modalidades', {
      torneo_id: torneoId,
      modalidad_id: modalityId(name),
      orden: index,
    });
  });

  const competitions = competitionsOf(settings).map((competition, index) => {
    const natural = `${String(modalityId(competition.modality))}:${String(categoryId(competition.category))}:${competition.division}`;
    const id = idFor(ids, `c:${natural}`);
    put('competencias', {
      id,
      torneo_id: torneoId,
      modalidad_id: modalityId(competition.modality),
      categoria_id: categoryId(competition.category),
      rama: competition.division,
      orden: index,
      codigo: tournament.eventCodes[competition.key] ?? null,
    });
    return { ...competition, id, natural };
  });
  const competitionByKey = new Map(
    competitions.map((competition) => [competition.key, competition]),
  );

  // Delegations: one per name (ignoring case, accents and spaces), spelled as its first player
  // has it, with the first code given.
  const codes = new Map<string, string>();
  for (const player of tournament.players) {
    const key = nameKey(player.delegation);
    if (key !== '' && player.delegationCode !== null && !codes.has(key)) {
      codes.set(key, player.delegationCode);
    }
  }
  const delegations = new Map<string, string>();
  for (const player of tournament.players) {
    const key = nameKey(player.delegation);
    if (key === '' || delegations.has(key)) continue;
    const id = idFor(ids, `d:${key}`);
    delegations.set(key, id);
    put('delegaciones', {
      id,
      torneo_id: torneoId,
      nombre: player.delegation.trim(),
      clave: key,
      codigo: codes.get(key) ?? null,
    });
  }

  tournament.players.forEach((player, index) => {
    const key = nameKey(player.delegation);
    put('inscripciones', {
      id: player.id,
      torneo_id: torneoId,
      numero: player.bib,
      nombre: player.name,
      genero: player.gender,
      ranking: player.ranking,
      delegacion_id: key === '' ? null : (delegations.get(key) ?? null),
      categoria_id: player.category === null ? null : categoryId(player.category),
      individual: player.modalities.individual,
      pareja_dobles: player.modalities.doubles,
      pareja_mixtos: player.modalities.mixed,
      equipo: player.modalities.team,
      orden: index,
      documento: player.document ?? null,
    });
    [...new Set(player.categories ?? [])].forEach((name, order) => {
      put('inscripcion_categorias', {
        inscripcion_id: player.id,
        categoria_id: categoryId(name),
        orden: order,
      });
    });
  });

  tournament.pairs.forEach((pair, index) => {
    const modalidad = modalityId(pair.modality);
    const categoria = categoryId(pair.category);
    put('parejas', {
      id: pair.id,
      torneo_id: torneoId,
      modalidad_id: modalidad,
      categoria_id: categoria,
      etiqueta: pair.label,
      orden: index,
    });
    pair.members.forEach((member, position) => {
      put('pareja_integrantes', {
        pareja_id: pair.id,
        modalidad_id: modalidad,
        categoria_id: categoria,
        posicion: position + 1,
        inscripcion_id: member.id,
      });
    });
  });

  tournament.teams.forEach((team, index) => {
    put('equipos', {
      id: team.id,
      torneo_id: torneoId,
      categoria_id: categoryId(team.category),
      etiqueta: team.label,
      nombre: team.name,
      orden: index,
    });
    team.members.forEach((member, position) => {
      put('equipo_integrantes', {
        equipo_id: team.id,
        posicion: position + 1,
        inscripcion_id: member.id,
      });
    });
  });

  /** The columns of a match's side: a player's, a pair's or a team's. */
  const sideColumns = (side: 1 | 2, participant: Participant | null | undefined) => {
    const of = (kind: 'player' | 'pair' | 'team') => {
      if (!participant) return null;
      const actual = isTeam(participant) ? 'team' : isPair(participant) ? 'pair' : 'player';
      return actual === kind ? participant.id : null;
    };
    return {
      [`lado_${String(side)}`]: of('player'),
      [`pareja_${String(side)}`]: of('pair'),
      [`equipo_${String(side)}`]: of('team'),
    };
  };

  /** One match of an encounter: its row and its sets (nothing if nothing was entered). */
  const addGame = (partidoId: string, numero: number, game: GameResult | null | undefined) => {
    if (!game) return;
    put('juegos', {
      partido_id: partidoId,
      numero,
      sets_cargados: game.sets.length,
      ausente: game.walkover === undefined ? null : game.walkover + 1,
      con_marcador: game.score !== undefined,
      marcador_1: game.score?.[0] ?? null,
      marcador_2: game.score?.[1] ?? null,
    });
    game.sets.forEach(([first, second], index) => {
      if (first === null && second === null) return;
      put('juego_sets', {
        partido_id: partidoId,
        juego: numero,
        numero: index + 1,
        puntos_1: first,
        puntos_2: second,
      });
    });
  };

  /**
   * An encounter's lineup: the toss (which team is ABC), each side's positions, doubles and
   * (Copa olímpica) A o B / X o Y.
   */
  const addLineup = (partidoId: string, lineup: TeamLineup | undefined) => {
    if (lineup && lineup.abc !== null) {
      put('encuentro_sorteo', { partido_id: partidoId, lado_abc: lineup.abc + 1 });
    }
    lineup?.players.forEach((players, side) => {
      players?.forEach((inscripcion, position) => {
        put('alineaciones', {
          partido_id: partidoId,
          lado: side + 1,
          posicion: position + 1,
          inscripcion_id: inscripcion,
        });
      });
    });
    lineup?.doubles.forEach((players, side) => {
      players?.forEach((inscripcion, order) => {
        put('alineacion_dobles', {
          partido_id: partidoId,
          lado: side + 1,
          orden: order + 1,
          inscripcion_id: inscripcion,
        });
      });
    });
    lineup?.chosen.forEach((inscripcion, side) => {
      if (inscripcion === null) return;
      put('alineacion_eleccion', {
        partido_id: partidoId,
        lado: side + 1,
        inscripcion_id: inscripcion,
      });
    });
  };

  /** The cards of a match (or, with `game`, of one match of an encounter). */
  const addCards = (partidoId: string, cards: MatchCards | undefined, game?: number) => {
    cards?.forEach((given, side) => {
      given.forEach(({ card, reason }, order) => {
        const row = {
          partido_id: partidoId,
          lado: side + 1,
          orden: order + 1,
          tipo: card,
          razon: reason,
        };
        if (game === undefined) put('tarjetas', row);
        else put('juego_tarjetas', { ...row, juego: game });
      });
    });
  };

  /** A match: its row, its sets and cards, and what it has entered. */
  const addMatch = (
    natural: string,
    match: Row,
    result: MatchResult | undefined,
    schedule: MatchSchedule | undefined,
    cards: MatchCards | undefined,
    gameCards: (MatchCards | undefined)[] = [],
  ) => {
    const id = idFor(ids, natural);
    put('partidos', {
      id,
      ...match,
      con_resultado: result !== undefined,
      sets_cargados: result ? result.sets.length : null,
      ausente: result?.walkover === undefined ? null : result.walkover + 1,
      con_marcador: result?.score !== undefined,
      marcador_1: result?.score?.[0] ?? null,
      marcador_2: result?.score?.[1] ?? null,
      horario_manual: schedule !== undefined,
      fecha: schedule?.date ?? null,
      hora: schedule?.time ?? null,
      mesa: schedule?.table ?? null,
    });
    result?.sets.forEach(([first, second], index) => {
      if (first === null && second === null) return;
      put('sets', { partido_id: id, numero: index + 1, puntos_1: first, puntos_2: second });
    });
    addCards(id, cards);
    addLineup(id, result?.lineup);
    result?.games?.forEach((game, index) => {
      addGame(id, index + 1, game);
    });
    gameCards.forEach((given, index) => {
      addCards(id, given, index + 1);
    });
    matches.set(id, matchRecord(result, schedule, cards, gameCards));
  };

  /** Cards of each match of an encounter, by the encounter's own key. */
  const gameCardsOf = (stage: CategoryStage, key: string) =>
    Array.from({ length: ENCOUNTER_GAMES }, (_, game) => stage.cards[gameCardKey(key, game)]);

  /** State and winner of a match from what was entered (both sides known). */
  const outcome = (result: MatchResult | undefined, matchRules = rules) => {
    const summary = summarizeMatch(result, matchRules);
    const winner = summary.finished && summary.winner !== null ? summary.winner + 1 : null;
    return {
      estado: winner !== null ? 'terminado' : summary.started ? 'en_juego' : 'listo',
      ganador: winner,
    };
  };

  for (const competition of competitions) {
    const stage = tournament.stages[competition.key];
    if (!stage) continue;
    const groups = stage.groups ?? [];
    const groupIds = groups.map((group, groupIndex) => {
      const id = idFor(ids, `g:${competition.natural}:${String(groupIndex + 1)}`);
      put('grupos', {
        id,
        competencia_id: competition.id,
        numero: groupIndex + 1,
        nombre: group.name,
        orden_desempate: group.tieOrder ?? null,
        ronda: roundOf(group),
      });
      group.players.forEach((member, position) => {
        const team = isTeam(member);
        put('grupo_integrantes', {
          grupo_id: id,
          competencia_id: competition.id,
          posicion: position + 1,
          inscripcion_id: team ? null : member.id,
          equipo_id: team ? member.id : null,
          ronda: roundOf(group),
        });
      });
      return id;
    });

    const counts = groups.map((group) => pairingsFor(group.players.length).length);
    // Match IDs go round by round (in «Grupos sucesivos»; a single round otherwise): a new
    // round's matches follow the earlier ones', which keep theirs.
    const numberOf = new Map<number, (matchIndex: number) => number>();
    let numbered = 0;
    for (const round of splitRounds(groups, {})) {
      const roundCounts = counts.slice(round.first, round.first + round.groups.length);
      const offset = numbered;
      round.groups.forEach((_, local) => {
        numberOf.set(
          round.first + local,
          (matchIndex) => offset + groupMatchNumber(roundCounts, local, matchIndex),
        );
      });
      numbered += sum(roundCounts);
    }
    groups.forEach((group, groupIndex) => {
      pairingsFor(group.players.length).forEach(([a, b], matchIndex) => {
        const result = stage.results[`${String(groupIndex)}-${String(matchIndex)}`];
        const key = scheduleKey('groups', groupIndex, matchIndex);
        addMatch(
          `p:${competition.natural}:g:${String(groupIndex + 1)}:${String(matchIndex)}`,
          {
            competencia_id: competition.id,
            fase: 'grupo',
            grupo_id: groupIds[groupIndex],
            ronda: null,
            posicion: matchIndex,
            numero: numberOf.get(groupIndex)?.(matchIndex) ?? 0,
            ...sideColumns(1, group.players[a]),
            ...sideColumns(2, group.players[b]),
            ...outcome(result),
          },
          result,
          stage.schedule[key],
          stage.cards[key],
          gameCardsOf(stage, key),
        );
      });
    });

    const { knockout } = stage;
    // Individual's bracket comes from the groups; doubles (and Equipos with 1 or 2 teams)
    // have none: their positions hold the pairs (teams) themselves.
    if (!knockout) continue;
    if (groups.length === 0 && knockout.slots.some((slot) => slot.kind === 'qualifier')) continue;
    const entry = isTeamCompetition(competition) ? 'equipo' : 'pareja';
    put('cuadros', {
      competencia_id: competition.id,
      tamano: knockout.size,
      avisos: knockout.warnings,
    });
    knockout.slots.forEach((slot, index) => {
      const qualifier = slot.kind === 'qualifier' ? slot : null;
      put('cuadro_posiciones', {
        competencia_id: competition.id,
        posicion: index + 1,
        tipo: slot.kind === 'entry' ? entry : slot.kind === 'bye' ? 'bye' : 'clasificado',
        grupo_id: qualifier ? (groupIds[qualifier.groupIndex] ?? null) : null,
        puesto: qualifier ? qualifier.place : null,
        pareja_id: slot.kind === 'entry' && entry === 'pareja' ? slot.id : null,
        equipo_id: slot.kind === 'entry' && entry === 'equipo' ? slot.id : null,
      });
    });
    const scope = scopeOf(tournament, competition.key);
    const played = knockoutRoundsOf(scope);
    if (!played) continue;
    const knockoutRules = { ...rules, setsPerMatch: settings.knockoutSetsPerMatch };
    const offset = sum(counts);
    const addKnockout = (match: KnockoutMatch, numero: number) => {
      const side = (entrant: Entrant) => (entrant.kind === 'player' ? entrant.player : null);
      const bye = match.entrants.some((entrant) => entrant.kind === 'bye');
      const key = `${String(match.round)}-${String(match.index)}`;
      const result = stage.knockoutResults[key];
      const schedule = scheduleKey('knockout', match.round, match.index);
      addMatch(
        `p:${competition.natural}:k:${String(match.round)}:${String(match.index)}`,
        {
          competencia_id: competition.id,
          fase: 'llave',
          grupo_id: null,
          ronda: match.round,
          posicion: match.index,
          numero,
          ...sideColumns(1, side(match.entrants[0])),
          ...sideColumns(2, side(match.entrants[1])),
          ...(bye
            ? { estado: 'bye', ganador: null }
            : match.playable
              ? outcome(result, knockoutRules)
              : { estado: 'pendiente', ganador: null }),
        },
        result,
        stage.schedule[schedule],
        stage.cards[schedule],
        gameCardsOf(stage, schedule),
      );
    };
    let before = 0;
    for (const round of played.rounds) {
      for (const match of round) addKnockout(match, offset + before + match.index + 1);
      before += round.length;
    }
    if (played.thirdPlace) addKnockout(played.thirdPlace, offset + before + 1);
  }

  tournament.program.days.forEach((day, dayOrder) => {
    const dayId = idFor(ids, `dia:${day.id}`);
    put('programa_dias', {
      id: dayId,
      torneo_id: torneoId,
      clave: day.id,
      orden: dayOrder,
      fecha: day.date,
    });
    day.rows.forEach((row, rowOrder) => {
      const rowId = idFor(ids, `fila:${day.id}:${row.id}`);
      put('programa_filas', {
        id: rowId,
        dia_id: dayId,
        clave: row.id,
        orden: rowOrder,
        inicio: row.start,
        fin: row.end,
        pausa: row.pause,
      });
      for (const [table, item] of Object.entries(row.cells)) {
        // A competition taken out of the tournament takes its cells with it.
        const competition = item && competitionByKey.get(item.competition);
        if (!item || !competition) continue;
        put('programa_celdas', {
          fila_id: rowId,
          mesa: Number(table),
          tipo: item.kind === 'group' ? 'grupo' : item.kind === 'match' ? 'partido' : 'ronda',
          competencia_id: competition.id,
          grupo_numero: item.kind === 'round' ? null : item.groupIndex + 1,
          partido_posicion: item.kind === 'match' ? item.matchIndex : null,
          ronda_jugadores: item.kind === 'round' ? item.players : null,
          tercer_puesto: item.kind === 'round' && item.thirdPlace === true,
        });
      }
    });
  });

  return { rows, matches };
}

/* ---------- Reading ---------- */

interface TournamentRow {
  id: string;
  slug: string;
  organizador_id: string;
  nombre: string;
  deporte_id: number;
  formato_id: number;
  fecha_inicio: string | null;
  fecha_fin: string | null;
  lugar: string;
  mesas: number;
  tamano_grupo: number;
  clasificados_por_grupo: 1 | 2;
  sembrado: boolean;
  puntuacion: 'points' | 'sets';
  sets_grupo: number;
  sets_llaves: number;
  puntos_set: number;
  margen_set: number;
  puntos_victoria: number;
  puntos_derrota: number;
  puntos_wo: number;
  tercer_puesto: boolean;
  minutos_partido: number;
  minutos_grupo: number;
  minutos_encuentro: number;
  ramas: Division[];
  sistema_equipos: TeamSystem;
  partidos_jugados: number | null;
  terminado: boolean | null;
}

/** A match of an encounter as stored. */
interface GameRow {
  partido_id: string;
  numero: number;
  sets_cargados: number;
  ausente: 1 | 2 | null;
  con_marcador: boolean;
  marcador_1: number | null;
  marcador_2: number | null;
}

interface TournamentData {
  torneo: TournamentRow;
  modalidades: { modalidad_id: number }[];
  competencias: {
    id: string;
    modalidad_id: number;
    categoria_id: number;
    rama: Division;
    codigo: string | null;
  }[];
  delegaciones: { id: string; nombre: string; clave: string; codigo: string | null }[];
  inscripciones: {
    id: string;
    numero: number;
    nombre: string;
    genero: Gender | null;
    ranking: number | null;
    delegacion_id: string | null;
    categoria_id: number | null;
    individual: boolean;
    pareja_dobles: string | null;
    pareja_mixtos: string | null;
    equipo: string | null;
    documento: string | null;
  }[];
  inscripcion_categorias: { inscripcion_id: string; categoria_id: number }[];
  parejas: {
    id: string;
    modalidad_id: number;
    categoria_id: number;
    etiqueta: string | null;
  }[];
  pareja_integrantes: { pareja_id: string; inscripcion_id: string }[];
  equipos: { id: string; categoria_id: number; etiqueta: string | null; nombre: string }[];
  equipo_integrantes: { equipo_id: string; inscripcion_id: string }[];
  grupos: {
    id: string;
    competencia_id: string;
    numero: number;
    nombre: string;
    orden_desempate: string[] | null;
    ronda: number;
  }[];
  grupo_integrantes: {
    grupo_id: string;
    inscripcion_id: string | null;
    equipo_id: string | null;
  }[];
  cuadros: { competencia_id: string; tamano: number; avisos: string[] }[];
  cuadro_posiciones: {
    competencia_id: string;
    tipo: 'clasificado' | 'bye' | 'pareja' | 'equipo';
    grupo_id: string | null;
    puesto: 1 | 2 | null;
    pareja_id: string | null;
    equipo_id: string | null;
  }[];
  partidos: {
    id: string;
    competencia_id: string;
    fase: 'grupo' | 'llave';
    grupo_id: string | null;
    ronda: number | null;
    posicion: number;
    con_resultado: boolean;
    sets_cargados: number | null;
    ausente: 1 | 2 | null;
    con_marcador: boolean;
    marcador_1: number | null;
    marcador_2: number | null;
    horario_manual: boolean;
    fecha: string | null;
    hora: string | null;
    mesa: number | null;
  }[];
  sets: { partido_id: string; numero: number; puntos_1: number | null; puntos_2: number | null }[];
  tarjetas: { partido_id: string; lado: 1 | 2; tipo: MatchCard; razon: string | null }[];
  encuentro_sorteo: { partido_id: string; lado_abc: 1 | 2 }[];
  alineaciones: { partido_id: string; lado: 1 | 2; posicion: number; inscripcion_id: string }[];
  alineacion_dobles: { partido_id: string; lado: 1 | 2; inscripcion_id: string }[];
  alineacion_eleccion: { partido_id: string; lado: 1 | 2; inscripcion_id: string }[];
  juegos: GameRow[];
  juego_sets: {
    partido_id: string;
    juego: number;
    numero: number;
    puntos_1: number | null;
    puntos_2: number | null;
  }[];
  juego_tarjetas: {
    partido_id: string;
    juego: number;
    lado: 1 | 2;
    tipo: MatchCard;
    razon: string | null;
  }[];
  programa_dias: { id: string; clave: string; fecha: string }[];
  programa_filas: {
    id: string;
    dia_id: string;
    clave: string;
    inicio: string;
    fin: string | null;
    pausa: string | null;
  }[];
  programa_celdas: {
    fila_id: string;
    mesa: number;
    tipo: 'grupo' | 'partido' | 'ronda';
    competencia_id: string;
    grupo_numero: number | null;
    partido_posicion: number | null;
    ronda_jugadores: number | null;
    tercer_puesto: boolean;
  }[];
}

/** The rows of one query as a JSON list, in order. */
const list = (select: string, order: string) =>
  `(SELECT coalesce(json_agg(x ORDER BY ${order}), '[]'::json) FROM (${select}) x)`;

const OF_COMPETITIONS = 'competencia_id IN (SELECT id FROM competencias WHERE torneo_id = $1)';
const MATCHES_OF =
  'JOIN partidos p ON p.id = r.partido_id JOIN competencias c ON c.id = p.competencia_id WHERE c.torneo_id = $1';
const ROWS_OF = 'JOIN programa_dias d ON d.id = f.dia_id WHERE d.torneo_id = $1';

/** Every row of a tournament, in one query (one round trip to the database). */
const TOURNAMENT_DATA = `SELECT
  (SELECT row_to_json(x) FROM (
    SELECT id, slug, organizador_id, nombre, deporte_id, formato_id,
           fecha_inicio::text AS fecha_inicio, fecha_fin::text AS fecha_fin, lugar, mesas,
           tamano_grupo, clasificados_por_grupo, sembrado, puntuacion, sets_grupo, sets_llaves,
           puntos_set, margen_set, puntos_victoria, puntos_derrota, puntos_wo, tercer_puesto,
           minutos_partido, minutos_grupo, minutos_encuentro, ramas, sistema_equipos,
           partidos_jugados, terminado
    FROM torneos WHERE id = $1) x) AS torneo,
  ${list('SELECT modalidad_id, orden FROM torneo_modalidades WHERE torneo_id = $1', 'x.orden')} AS modalidades,
  ${list('SELECT id, modalidad_id, categoria_id, rama, orden, codigo FROM competencias WHERE torneo_id = $1', 'x.orden')} AS competencias,
  ${list('SELECT id, nombre, clave, codigo FROM delegaciones WHERE torneo_id = $1', 'x.clave')} AS delegaciones,
  ${list(
    `SELECT id, numero, nombre, genero, ranking, delegacion_id, categoria_id, individual,
            pareja_dobles, pareja_mixtos, equipo, orden, documento
     FROM inscripciones WHERE torneo_id = $1`,
    'x.orden',
  )} AS inscripciones,
  ${list(
    `SELECT r.inscripcion_id, r.categoria_id, r.orden FROM inscripcion_categorias r
     JOIN inscripciones i ON i.id = r.inscripcion_id WHERE i.torneo_id = $1`,
    'x.inscripcion_id, x.orden',
  )} AS inscripcion_categorias,
  ${list('SELECT id, modalidad_id, categoria_id, etiqueta, orden FROM parejas WHERE torneo_id = $1', 'x.orden')} AS parejas,
  ${list(
    `SELECT r.pareja_id, r.posicion, r.inscripcion_id FROM pareja_integrantes r
     JOIN parejas p ON p.id = r.pareja_id WHERE p.torneo_id = $1`,
    'x.pareja_id, x.posicion',
  )} AS pareja_integrantes,
  ${list('SELECT id, categoria_id, etiqueta, nombre, orden FROM equipos WHERE torneo_id = $1', 'x.orden')} AS equipos,
  ${list(
    `SELECT r.equipo_id, r.posicion, r.inscripcion_id FROM equipo_integrantes r
     JOIN equipos e ON e.id = r.equipo_id WHERE e.torneo_id = $1`,
    'x.equipo_id, x.posicion',
  )} AS equipo_integrantes,
  ${list(`SELECT id, competencia_id, numero, nombre, orden_desempate, ronda FROM grupos WHERE ${OF_COMPETITIONS}`, 'x.competencia_id, x.numero')} AS grupos,
  ${list(`SELECT grupo_id, posicion, inscripcion_id, equipo_id FROM grupo_integrantes WHERE ${OF_COMPETITIONS}`, 'x.grupo_id, x.posicion')} AS grupo_integrantes,
  ${list(`SELECT competencia_id, tamano, avisos FROM cuadros WHERE ${OF_COMPETITIONS}`, 'x.competencia_id')} AS cuadros,
  ${list(`SELECT competencia_id, posicion, tipo, grupo_id, puesto, pareja_id, equipo_id FROM cuadro_posiciones WHERE ${OF_COMPETITIONS}`, 'x.competencia_id, x.posicion')} AS cuadro_posiciones,
  ${list(
    `SELECT id, competencia_id, fase, grupo_id, ronda, posicion, numero, con_resultado, sets_cargados,
            ausente, con_marcador, marcador_1, marcador_2, horario_manual, fecha::text AS fecha,
            to_char(hora, 'HH24:MI') AS hora, mesa
     FROM partidos WHERE ${OF_COMPETITIONS}`,
    'x.competencia_id, x.numero',
  )} AS partidos,
  ${list(`SELECT r.partido_id, r.numero, r.puntos_1, r.puntos_2 FROM sets r ${MATCHES_OF}`, 'x.partido_id, x.numero')} AS sets,
  ${list(`SELECT r.partido_id, r.lado, r.orden, r.tipo, r.razon FROM tarjetas r ${MATCHES_OF}`, 'x.partido_id, x.lado, x.orden')} AS tarjetas,
  ${list(`SELECT r.partido_id, r.lado_abc FROM encuentro_sorteo r ${MATCHES_OF}`, 'x.partido_id')} AS encuentro_sorteo,
  ${list(`SELECT r.partido_id, r.lado, r.posicion, r.inscripcion_id FROM alineaciones r ${MATCHES_OF}`, 'x.partido_id, x.lado, x.posicion')} AS alineaciones,
  ${list(`SELECT r.partido_id, r.lado, r.orden, r.inscripcion_id FROM alineacion_dobles r ${MATCHES_OF}`, 'x.partido_id, x.lado, x.orden')} AS alineacion_dobles,
  ${list(`SELECT r.partido_id, r.lado, r.inscripcion_id FROM alineacion_eleccion r ${MATCHES_OF}`, 'x.partido_id, x.lado')} AS alineacion_eleccion,
  ${list(
    `SELECT r.partido_id, r.numero, r.sets_cargados, r.ausente, r.con_marcador, r.marcador_1,
            r.marcador_2
     FROM juegos r ${MATCHES_OF}`,
    'x.partido_id, x.numero',
  )} AS juegos,
  ${list(`SELECT r.partido_id, r.juego, r.numero, r.puntos_1, r.puntos_2 FROM juego_sets r ${MATCHES_OF}`, 'x.partido_id, x.juego, x.numero')} AS juego_sets,
  ${list(`SELECT r.partido_id, r.juego, r.lado, r.orden, r.tipo, r.razon FROM juego_tarjetas r ${MATCHES_OF}`, 'x.partido_id, x.juego, x.lado, x.orden')} AS juego_tarjetas,
  ${list('SELECT id, clave, orden, fecha::text AS fecha FROM programa_dias WHERE torneo_id = $1', 'x.orden')} AS programa_dias,
  ${list(
    `SELECT f.id, f.dia_id, f.clave, f.orden, to_char(f.inicio, 'HH24:MI') AS inicio,
            to_char(f.fin, 'HH24:MI') AS fin, f.pausa
     FROM programa_filas f ${ROWS_OF}`,
    'x.dia_id, x.orden',
  )} AS programa_filas,
  ${list(
    `SELECT r.fila_id, r.mesa, r.tipo, r.competencia_id, r.grupo_numero, r.partido_posicion,
            r.ronda_jugadores, r.tercer_puesto
     FROM programa_celdas r JOIN programa_filas f ON f.id = r.fila_id ${ROWS_OF}`,
    'x.fila_id, x.mesa',
  )} AS programa_celdas`.replaceAll('$1', () => '$1::uuid');

const groupBy = <T, K>(items: T[], keyOf: (item: T) => K): Map<K, T[]> => {
  const groups = new Map<K, T[]>();
  for (const item of items) {
    const key = keyOf(item);
    const list = groups.get(key);
    if (list) list.push(item);
    else groups.set(key, [item]);
  }
  return groups;
};

const unique = <T>(values: T[]): T[] => [...new Set(values)];

/** A competition's modality as read (only the played ones have competitions). */
function playedModality(name: string): PlayedModality {
  const found = PLAYED_MODALITIES.find((modality) => modality === name);
  if (!found) throw new Error(`La modalidad «${name}» no tiene competencias.`);
  return found;
}

/** A pair's modality as read. */
function pairModality(name: string): PairModality {
  const found = PAIR_MODALITIES.find((modality) => modality === name);
  if (!found) throw new Error(`La modalidad «${name}» no se juega en parejas.`);
  return found;
}

/** The Tournament put together from its rows (and the uuid of each row by its natural key). */
function assemble(data: TournamentData): { tournament: Tournament; ids: Map<string, string> } {
  const ids = new Map<string, string>();
  const row = data.torneo;

  const competitions = data.competencias.map((competition) => {
    const category = catalog.categoryName(competition.categoria_id);
    const modality = playedModality(catalog.modalityName(competition.modalidad_id));
    const natural = `${String(competition.modalidad_id)}:${String(competition.categoria_id)}:${competition.rama}`;
    ids.set(`c:${natural}`, competition.id);
    return {
      ...competition,
      category,
      modality,
      natural,
      key: competitionKey(modality, category, competition.rama),
    };
  });
  const competitionById = new Map(competitions.map((competition) => [competition.id, competition]));

  const delegations = new Map(data.delegaciones.map((delegation) => [delegation.id, delegation]));
  for (const delegation of data.delegaciones) ids.set(`d:${delegation.clave}`, delegation.id);

  const categoriesOf = groupBy(data.inscripcion_categorias, (entry) => entry.inscripcion_id);
  const players = data.inscripciones.map((entry): Player => {
    const delegation =
      entry.delegacion_id === null ? undefined : delegations.get(entry.delegacion_id);
    const categories = (categoriesOf.get(entry.id) ?? []).map((category) =>
      catalog.categoryName(category.categoria_id),
    );
    return {
      id: entry.id,
      name: entry.nombre,
      bib: entry.numero,
      delegation: delegation?.nombre ?? '',
      delegationCode: delegation?.codigo ?? null,
      ranking: entry.ranking,
      gender: entry.genero,
      category: entry.categoria_id === null ? null : catalog.categoryName(entry.categoria_id),
      ...(categories.length > 0 ? { categories } : {}),
      modalities: {
        individual: entry.individual,
        doubles: entry.pareja_dobles,
        mixed: entry.pareja_mixtos,
        team: entry.equipo,
      },
      ...(entry.documento === null ? {} : { document: entry.documento }),
    };
  });
  const playerById = new Map(players.map((player) => [player.id, player]));

  const membersOfPair = groupBy(data.pareja_integrantes, (member) => member.pareja_id);
  const pairs = data.parejas.flatMap((entry): Pair[] => {
    const members = (membersOfPair.get(entry.id) ?? []).flatMap((member) => {
      const player = playerById.get(member.inscripcion_id);
      return player ? [player] : [];
    });
    const first = members.at(0);
    const second = members.at(1);
    // A pair always has its two players (a pair missing one isn't read).
    if (!first || !second) return [];
    return [
      {
        id: entry.id,
        modality: pairModality(catalog.modalityName(entry.modalidad_id)),
        category: catalog.categoryName(entry.categoria_id),
        label: entry.etiqueta,
        members: [first, second],
      },
    ];
  });

  const membersOfTeam = groupBy(data.equipo_integrantes, (member) => member.equipo_id);
  const teams = data.equipos.flatMap((entry): Team[] => {
    const members = (membersOfTeam.get(entry.id) ?? []).flatMap((member) => {
      const player = playerById.get(member.inscripcion_id);
      return player ? [player] : [];
    });
    if (members.length === 0) return [];
    return [
      {
        id: entry.id,
        modality: TEAM_MODALITY,
        category: catalog.categoryName(entry.categoria_id),
        label: entry.etiqueta,
        name: entry.nombre,
        members,
      },
    ];
  });
  const teamById = new Map(teams.map((team) => [team.id, team]));

  const groupNumber = new Map(data.grupos.map((group) => [group.id, group.numero]));
  const membersOf = groupBy(data.grupo_integrantes, (member) => member.grupo_id);
  const groupsOf = groupBy(data.grupos, (group) => group.competencia_id);
  const bracketOf = new Map(data.cuadros.map((bracket) => [bracket.competencia_id, bracket]));
  const slotsOf = groupBy(data.cuadro_posiciones, (slot) => slot.competencia_id);
  const matchesOf = groupBy(data.partidos, (match) => match.competencia_id);
  const setsOf = groupBy(data.sets, (set) => set.partido_id);
  const cardsOf = groupBy(data.tarjetas, (card) => card.partido_id);
  const lineupOf = groupBy(data.alineaciones, (entry) => entry.partido_id);
  const tossOf = new Map(data.encuentro_sorteo.map((toss) => [toss.partido_id, toss.lado_abc]));
  const doublesOf = groupBy(data.alineacion_dobles, (entry) => entry.partido_id);
  const chosenOf = groupBy(data.alineacion_eleccion, (entry) => entry.partido_id);
  const gamesOf = groupBy(data.juegos, (game) => game.partido_id);
  const gameSetsOf = groupBy(data.juego_sets, (set) => `${set.partido_id}|${String(set.juego)}`);
  const gameCardsOfMatch = groupBy(data.juego_tarjetas, (card) => card.partido_id);

  /** Cards as stored, by side. */
  const sidesOf = (given: { lado: 1 | 2; tipo: MatchCard; razon: string | null }[]) => {
    const sides: MatchCards = [[], []];
    for (const card of given) {
      sides[card.lado - 1].push({ card: card.tipo, reason: card.razon } satisfies GivenCard);
    }
    return sides;
  };

  /** An encounter's lineup and matches as stored. */
  const encounterOf = (partidoId: string): Pick<MatchResult, 'lineup' | 'games'> => {
    const sideOf = (rows: { lado: 1 | 2; inscripcion_id: string }[], lado: 1 | 2) => {
      const ids = rows.filter((row) => row.lado === lado).map((row) => row.inscripcion_id);
      return ids.length > 0 ? ids : null;
    };
    const lineupRows = lineupOf.get(partidoId) ?? [];
    const doublesRows = doublesOf.get(partidoId) ?? [];
    const chosenRows = chosenOf.get(partidoId) ?? [];
    const pair = (ids: string[] | null): [string, string] | null => {
      const first = ids?.at(0);
      const second = ids?.at(1);
      return first !== undefined && second !== undefined ? [first, second] : null;
    };
    const toss = tossOf.get(partidoId);
    const lineup: TeamLineup = {
      abc: toss === undefined ? null : toss === 1 ? 0 : 1,
      players: [sideOf(lineupRows, 1), sideOf(lineupRows, 2)],
      doubles: [pair(sideOf(doublesRows, 1)), pair(sideOf(doublesRows, 2))],
      chosen: [sideOf(chosenRows, 1)?.at(0) ?? null, sideOf(chosenRows, 2)?.at(0) ?? null],
    };
    const given =
      lineup.abc !== null ||
      lineup.players.some(Boolean) ||
      lineup.doubles.some(Boolean) ||
      lineup.chosen.some((id) => id !== null);
    const games: (GameResult | null)[] = [];
    for (const game of gamesOf.get(partidoId) ?? []) {
      const sets = Array.from({ length: game.sets_cargados }, (): SetScore => [null, null]);
      for (const set of gameSetsOf.get(`${partidoId}|${String(game.numero)}`) ?? []) {
        sets[set.numero - 1] = [set.puntos_1, set.puntos_2];
      }
      while (games.length < game.numero - 1) games.push(null);
      games.push({
        sets,
        ...(game.con_marcador ? { score: [game.marcador_1, game.marcador_2] } : {}),
        ...(game.ausente === null ? {} : { walkover: game.ausente === 1 ? 0 : 1 }),
      });
    }
    return { ...(given ? { lineup } : {}), games };
  };

  const stages: Partial<Record<string, CategoryStage>> = {};
  for (const competition of competitions) {
    const groupRows = groupsOf.get(competition.id) ?? [];
    const bracket = bracketOf.get(competition.id);
    if (groupRows.length === 0 && !bracket) continue;

    const groups = groupRows.map((group): Group<Participant> => {
      ids.set(`g:${competition.natural}:${String(group.numero)}`, group.id);
      return {
        name: group.nombre,
        players: (membersOf.get(group.id) ?? []).flatMap((member): Participant[] => {
          const participant =
            member.equipo_id !== null
              ? teamById.get(member.equipo_id)
              : member.inscripcion_id !== null
                ? playerById.get(member.inscripcion_id)
                : undefined;
          return participant ? [participant] : [];
        }),
        ...(group.orden_desempate === null ? {} : { tieOrder: group.orden_desempate }),
        ...(group.ronda === 1 ? {} : { round: group.ronda }),
      };
    });

    const knockout: KnockoutDraw | null = bracket
      ? {
          size: bracket.tamano,
          slots: (slotsOf.get(competition.id) ?? []).map((slot): BracketSlot => {
            if (slot.tipo === 'equipo' && slot.equipo_id !== null) {
              return { kind: 'entry', id: slot.equipo_id };
            }
            if (slot.tipo === 'pareja' && slot.pareja_id !== null) {
              return { kind: 'entry', id: slot.pareja_id };
            }
            if (slot.tipo === 'bye' || slot.grupo_id === null || slot.puesto === null) {
              return { kind: 'bye' };
            }
            return {
              kind: 'qualifier',
              place: slot.puesto,
              groupIndex: (groupNumber.get(slot.grupo_id) ?? 1) - 1,
            };
          }),
          warnings: bracket.avisos,
        }
      : null;

    const results: Results = {};
    const knockoutResults: Results = {};
    const schedule: CategoryStage['schedule'] = {};
    const cards: CategoryStage['cards'] = {};
    for (const match of matchesOf.get(competition.id) ?? []) {
      const group = match.grupo_id === null ? undefined : groupNumber.get(match.grupo_id);
      const inGroup = match.fase === 'grupo' && group !== undefined;
      const first = inGroup ? group - 1 : (match.ronda ?? 0);
      ids.set(
        inGroup
          ? `p:${competition.natural}:g:${String(group)}:${String(match.posicion)}`
          : `p:${competition.natural}:k:${String(first)}:${String(match.posicion)}`,
        match.id,
      );
      const key = scheduleKey(inGroup ? 'groups' : 'knockout', first, match.posicion);
      if (match.con_resultado) {
        const sets = Array.from({ length: match.sets_cargados ?? 0 }, (): SetScore => [null, null]);
        for (const set of setsOf.get(match.id) ?? []) {
          sets[set.numero - 1] = [set.puntos_1, set.puntos_2];
        }
        const result: MatchResult = {
          sets,
          ...(match.con_marcador ? { score: [match.marcador_1, match.marcador_2] } : {}),
          ...(match.ausente === null ? {} : { walkover: match.ausente === 1 ? 0 : 1 }),
          // In Equipos every result is an encounter (`games`, even if none entered).
          ...(isTeamCompetition(competition) ? encounterOf(match.id) : {}),
        };
        (inGroup ? results : knockoutResults)[`${String(first)}-${String(match.posicion)}`] =
          result;
      }
      if (match.horario_manual) {
        schedule[key] = { date: match.fecha, time: match.hora, table: match.mesa };
      }
      const given = cardsOf.get(match.id);
      if (given) cards[key] = sidesOf(given);
      const byGame = groupBy(gameCardsOfMatch.get(match.id) ?? [], (card) => card.juego);
      for (const [game, gameCards] of byGame)
        cards[gameCardKey(key, game - 1)] = sidesOf(gameCards);
    }

    stages[competition.key] = {
      groups: groups.length > 0 ? groups : null,
      results,
      knockout,
      knockoutResults,
      schedule,
      cards,
    };
  }

  const rowsOfDay = groupBy(data.programa_filas, (entry) => entry.dia_id);
  const cellsOfRow = groupBy(data.programa_celdas, (cell) => cell.fila_id);
  const days = data.programa_dias.map((day): ProgramDay => {
    ids.set(`dia:${day.clave}`, day.id);
    return {
      id: day.clave,
      date: day.fecha,
      rows: (rowsOfDay.get(day.id) ?? []).map((entry) => {
        ids.set(`fila:${day.clave}:${entry.clave}`, entry.id);
        const cells: Partial<Record<string, ProgramItem>> = {};
        for (const cell of cellsOfRow.get(entry.id) ?? []) {
          const competition = competitionById.get(cell.competencia_id)?.key ?? '';
          cells[String(cell.mesa)] =
            cell.tipo === 'grupo'
              ? { kind: 'group', competition, groupIndex: (cell.grupo_numero ?? 1) - 1 }
              : cell.tipo === 'partido'
                ? {
                    kind: 'match',
                    competition,
                    groupIndex: (cell.grupo_numero ?? 1) - 1,
                    matchIndex: cell.partido_posicion ?? 0,
                  }
                : cell.tercer_puesto
                  ? {
                      kind: 'round',
                      competition,
                      players: cell.ronda_jugadores ?? 2,
                      thirdPlace: true,
                    }
                  : { kind: 'round', competition, players: cell.ronda_jugadores ?? 2 };
        }
        return { id: entry.clave, start: entry.inicio, end: entry.fin, pause: entry.pausa, cells };
      }),
    };
  });

  const eventCodes: Partial<Record<string, string>> = {};
  for (const competition of competitions) {
    if (competition.codigo !== null) eventCodes[competition.key] = competition.codigo;
  }

  const tournament: Tournament = {
    id: row.slug,
    name: row.nombre,
    ownerId: row.organizador_id,
    settings: {
      sport: catalog.sportName(row.deporte_id),
      format: catalog.formatName(row.formato_id),
      modalities: data.modalidades.map((entry) => catalog.modalityName(entry.modalidad_id)),
      categories: unique(competitions.map((competition) => competition.category)),
      divisions: row.ramas,
      startDate: row.fecha_inicio,
      endDate: row.fecha_fin,
      location: row.lugar,
      tables: row.mesas,
      defaultGroupSize: row.tamano_grupo,
      qualifiersPerGroup: row.clasificados_por_grupo,
      seeded: row.sembrado,
      groupRules: {
        setsPerMatch: row.sets_grupo,
        scoring: row.puntuacion,
        gamePoints: row.puntos_set,
        winMargin: row.margen_set,
        points: { win: row.puntos_victoria, loss: row.puntos_derrota, walkover: row.puntos_wo },
      },
      knockoutSetsPerMatch: row.sets_llaves,
      thirdPlaceMatch: row.tercer_puesto,
      teamSystem: row.sistema_equipos,
    },
    players,
    pairs,
    teams,
    stages,
    program: {
      days,
      minutes: {
        match: row.minutos_partido,
        group: row.minutos_grupo,
        encounter: row.minutos_encuentro,
      },
    },
    eventCodes,
  };
  return { tournament, ids };
}

/** A tournament by its uuid, read whole; null if there is none. */
export async function loadTournamentById(sql: Sql, id: string): Promise<LoadedTournament | null> {
  const data = (await sql.query<TournamentData | { torneo: null }>(TOURNAMENT_DATA, [id])).at(0);
  if (!data?.torneo) return null;
  const { tournament, ids } = assemble(data);
  const loaded: LoadedTournament = {
    id,
    tournament,
    ids,
    snapshot: { rows: emptyRows(), matches: new Map() },
  };
  // The summary as stored: a save writes it again only if it changed (or was missing).
  const { partidos_jugados, terminado } = data.torneo;
  loaded.snapshot = rowsOf(loaded, { partidos_jugados, terminado });
  return loaded;
}

/**
 * Works out the summary of the tournaments that don't have it yet (saved before it existed),
 * once, on start. Returns how many.
 */
export async function fillMissingSummaries(sql: Sql): Promise<number> {
  const missing = await sql.query<{ id: string }>(
    'SELECT id FROM torneos WHERE partidos_jugados IS NULL OR terminado IS NULL',
  );
  for (const { id } of missing) {
    const loaded = await loadTournamentById(sql, id);
    if (!loaded) continue;
    const { partidos_jugados, terminado } = summaryColumns(loaded.tournament);
    await sql.query('UPDATE torneos SET partidos_jugados = $2, terminado = $3 WHERE id = $1', [
      id,
      partidos_jugados,
      terminado,
    ]);
  }
  return missing.length;
}

/**
 * A tournament by its slug, read whole; null if there is none. With `lock`, its row stays
 * locked until the transaction ends: whoever changes it at the same time waits for this one.
 */
export async function loadTournamentRows(
  sql: Sql,
  slug: string,
  lock: boolean,
): Promise<LoadedTournament | null> {
  const found = (
    await sql.query<{ id: string }>(
      `SELECT id FROM torneos WHERE slug = $1${lock ? ' FOR UPDATE' : ''}`,
      [slug],
    )
  ).at(0);
  return found ? loadTournamentById(sql, found.id) : null;
}

/* ---------- Writing ---------- */

/** Rows of a table given as one JSON list, typed as the table's own rows. */
const fromJson = (table: string) => `jsonb_populate_recordset(NULL::${table}, $1::jsonb)`;

async function writeRows(sql: Sql, before: Rows, after: Rows): Promise<void> {
  // Children first when deleting, parents first when writing.
  for (const { name, key } of [...TABLES].reverse()) {
    const gone = [...before[name]]
      .filter(([rowKey]) => !after[name].has(rowKey))
      .map(([, row]) => Object.fromEntries(key.map((column) => [column, row[column]])));
    if (gone.length === 0) continue;
    await sql.query(
      `DELETE FROM ${name} AS t USING ${fromJson(name)} AS v WHERE ${key.map((column) => `t.${column} = v.${column}`).join(' AND ')}`,
      [JSON.stringify(gone)],
    );
  }
  for (const { name, key } of TABLES) {
    const changed: Row[] = [];
    const added: Row[] = [];
    for (const [rowKey, row] of after[name]) {
      const old = before[name].get(rowKey);
      if (!old) added.push(row);
      else if (JSON.stringify(old) !== JSON.stringify(row)) changed.push(row);
    }
    // Updates before inserts: a time-out moved to another place in the list is never twice.
    const sample = changed.at(0);
    if (sample) {
      const columns = Object.keys(sample).filter(
        (column) => !(key as readonly string[]).includes(column),
      );
      await sql.query(
        `UPDATE ${name} AS t SET ${columns.map((column) => `${column} = v.${column}`).join(', ')}
         FROM ${fromJson(name)} AS v WHERE ${key.map((column) => `t.${column} = v.${column}`).join(' AND ')}`,
        [JSON.stringify(changed)],
      );
    }
    const first = added.at(0);
    if (first) {
      const columns = Object.keys(first).join(', ');
      await sql.query(`INSERT INTO ${name} (${columns}) SELECT ${columns} FROM ${fromJson(name)}`, [
        JSON.stringify(added),
      ]);
    }
  }
}

interface AuditEvent {
  torneo_id: string;
  usuario_id: string | null;
  entidad: string;
  entidad_id: string;
  accion: string;
  antes: unknown;
  despues: unknown;
}

async function audit(sql: Sql, events: AuditEvent[]): Promise<void> {
  if (events.length === 0) return;
  await sql.query(
    `INSERT INTO eventos (torneo_id, usuario_id, entidad, entidad_id, accion, antes, despues)
     SELECT torneo_id, usuario_id, entidad, entidad_id, accion, antes, despues
     FROM ${fromJson('eventos')}`,
    [JSON.stringify(events)],
  );
}

const FIELDS = [
  ['result', 'resultado'],
  ['schedule', 'horario'],
  ['cards', 'tarjetas'],
] as const;

/** Writes what changed in the tournament since it was read (all of it, if it is new). */
export async function saveTournamentRows(
  sql: Sql,
  loaded: LoadedTournament,
  userId: string | null,
): Promise<void> {
  const before = loaded.snapshot;
  const after = rowsOf(loaded, summaryColumns(loaded.tournament));
  await writeRows(sql, before.rows, after.rows);

  const event = (
    entidad: string,
    entidadId: string,
    accion: string,
    antes: unknown,
    despues: unknown,
  ) => ({
    torneo_id: loaded.id,
    usuario_id: userId,
    entidad,
    entidad_id: entidadId,
    accion,
    antes,
    despues,
  });
  const events: AuditEvent[] = [];
  if (before.rows.torneos.size === 0) {
    events.push(event('torneo', loaded.id, 'creado', null, { slug: loaded.tournament.id }));
  }
  for (const [id, now] of after.matches) {
    const was = before.matches.get(id);
    if (!was) continue;
    for (const [field, accion] of FIELDS) {
      if (JSON.stringify(was[field]) !== JSON.stringify(now[field])) {
        events.push(event('partido', id, accion, was[field], now[field]));
      }
    }
  }
  // A player replaced in a pair (the pair keeps its place in the bracket).
  for (const [key, now] of after.rows.pareja_integrantes) {
    const was = before.rows.pareja_integrantes.get(key);
    if (was && was.inscripcion_id !== now.inscripcion_id) {
      events.push(
        event(
          'pareja',
          String(now.pareja_id),
          'integrante',
          { posicion: was.posicion, inscripcion_id: was.inscripcion_id },
          { posicion: now.posicion, inscripcion_id: now.inscripcion_id },
        ),
      );
    }
  }
  // A player replaced in a team (the team keeps its place in its group).
  for (const [key, now] of after.rows.equipo_integrantes) {
    const was = before.rows.equipo_integrantes.get(key);
    if (was && was.inscripcion_id !== now.inscripcion_id) {
      events.push(
        event(
          'equipo',
          String(now.equipo_id),
          'integrante',
          { posicion: was.posicion, inscripcion_id: was.inscripcion_id },
          { posicion: now.posicion, inscripcion_id: now.inscripcion_id },
        ),
      );
    }
  }
  await audit(sql, events);
  loaded.snapshot = after;
}

/** Deletes the tournament: every row of it goes with it (ON DELETE CASCADE). */
export async function deleteTournamentRows(
  sql: Sql,
  loaded: LoadedTournament,
  userId: string | null,
): Promise<void> {
  await sql.query('DELETE FROM torneos WHERE id = $1', [loaded.id]);
  await audit(sql, [
    {
      torneo_id: loaded.id,
      usuario_id: userId,
      entidad: 'torneo',
      entidad_id: loaded.id,
      accion: 'borrado',
      antes: { slug: loaded.tournament.id, nombre: loaded.tournament.name },
      despues: null,
    },
  ]);
}

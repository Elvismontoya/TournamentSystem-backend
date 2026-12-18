// Controllers: read the request, call a service, write the response (no rules here).
import type { Request, RequestHandler } from 'express';
import type { BracketSlot } from '../domain/knockout.ts';
import { textToRows } from '../domain/playerImport.ts';
import type { Gender } from '../domain/players.ts';
import { HttpError } from '../httpError.ts';
import { currentUser } from '../middleware/auth.ts';
import * as programService from '../services/program.service.ts';
import * as service from '../services/tournament.service.ts';
import {
  body,
  bool,
  int,
  intOrNull,
  intParam,
  optionalStr,
  side,
  str,
  strList,
  strOrNull,
  textParam,
} from './parse.ts';

const id = (request: Request) => textParam(request, 'tournamentId');
/** Category of the competition (/categorias/:category/…), as in the settings. */
const category = (request: Request) => textParam(request, 'category');

export const getTournament: RequestHandler = (request, response) => {
  response.json(service.getTournament(id(request)));
};

/** Body of POST /api/torneos and PUT /configuracion: name plus every setting. */
function settingsBody(data: Record<string, unknown>): service.SettingsUpdate {
  const scoring = data.scoring === undefined ? undefined : str(data.scoring, 'scoring');
  if (scoring !== undefined && scoring !== 'points' && scoring !== 'sets') {
    throw new HttpError(400, '«scoring» debe ser "points" o "sets".');
  }
  return {
    name: str(data.name, 'name'),
    sport: str(data.sport, 'sport'),
    format: str(data.format, 'format'),
    modalities: strList(data.modalities, 'modalities'),
    categories: strList(data.categories, 'categories'),
    ...(data.divisions === undefined ? {} : { divisions: strList(data.divisions, 'divisions') }),
    startDate: strOrNull(data.startDate, 'startDate'),
    endDate: strOrNull(data.endDate, 'endDate'),
    location: optionalStr(data.location, 'location'),
    tables: int(data.tables, 'tables'),
    defaultGroupSize: int(data.defaultGroupSize, 'defaultGroupSize'),
    seeded: bool(data.seeded, 'seeded'),
    setsPerMatch: int(data.setsPerMatch, 'setsPerMatch'),
    knockoutSetsPerMatch: int(data.knockoutSetsPerMatch, 'knockoutSetsPerMatch'),
    // Fixed (11 and 2): optional, and if sent they must be those (the service checks).
    ...(data.gamePoints === undefined ? {} : { gamePoints: int(data.gamePoints, 'gamePoints') }),
    ...(data.winMargin === undefined ? {} : { winMargin: int(data.winMargin, 'winMargin') }),
    // Optional: left out, they keep their current value (or the default when creating).
    ...(scoring === undefined ? {} : { scoring }),
    ...(data.qualifiersPerGroup === undefined
      ? {}
      : { qualifiersPerGroup: int(data.qualifiersPerGroup, 'qualifiersPerGroup') }),
    ...(data.thirdPlaceMatch === undefined
      ? {}
      : { thirdPlaceMatch: bool(data.thirdPlaceMatch, 'thirdPlaceMatch') }),
    pointsWin: int(data.pointsWin, 'pointsWin'),
    pointsLoss: int(data.pointsLoss, 'pointsLoss'),
    pointsWalkover: int(data.pointsWalkover, 'pointsWalkover'),
    ...(data.teamSystem === undefined ? {} : { teamSystem: str(data.teamSystem, 'teamSystem') }),
  };
}

export const listTournaments: RequestHandler = async (_request, response) => {
  response.json(await service.listTournaments(currentUser(response).id));
};

export const createTournament: RequestHandler = async (request, response) => {
  response
    .status(201)
    .json(await service.createTournament(settingsBody(body(request)), currentUser(response).id));
};

export const updateSettings: RequestHandler = (request, response) => {
  response.json(service.updateSettings(id(request), settingsBody(body(request))));
};

export const deleteTournament: RequestHandler = (request, response) => {
  service.deleteTournament(id(request));
  response.sendStatus(204);
};

/** "F", "M" or null (not given). */
function genderOf(value: unknown): Gender | null {
  if (value === undefined || value === null || value === '') return null;
  if (value === 'F' || value === 'M') return value;
  throw new HttpError(400, '«gender» debe ser "F", "M" o null.');
}

/**
 * Delegation code, gender, category and categories played of a player, only when sent (an
 * edit may leave them out).
 */
function playerDetails(data: Record<string, unknown>): {
  delegationCode?: string | null;
  gender?: Gender | null;
  category?: string | null;
  categories?: string[];
  document?: string | null;
} {
  return {
    ...(data.document === undefined ? {} : { document: strOrNull(data.document, 'document') }),
    ...(data.delegationCode === undefined
      ? {}
      : { delegationCode: strOrNull(data.delegationCode, 'delegationCode') }),
    ...(data.gender === undefined ? {} : { gender: genderOf(data.gender) }),
    ...(data.category === undefined ? {} : { category: strOrNull(data.category, 'category') }),
    ...(data.categories === undefined
      ? {}
      : { categories: strList(data.categories, 'categories') }),
  };
}

export const addPlayer: RequestHandler = (request, response) => {
  const data = body(request);
  const bib = intOrNull(data.bib, 'bib');
  const individual = data.individual === undefined ? true : bool(data.individual, 'individual');
  const result = service.addPlayer(id(request), {
    name: str(data.name, 'name'),
    delegation: optionalStr(data.delegation, 'delegation'),
    ranking: intOrNull(data.ranking, 'ranking'),
    ...(bib === null ? {} : { bib }),
    ...playerDetails(data),
    modalities: { individual, doubles: null, mixed: null, team: null },
  });
  response.status(201).json(result);
};

const playerId = (request: Request) => textParam(request, 'playerId');

export const updatePlayer: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.updatePlayer(id(request), playerId(request), {
      name: str(data.name, 'name'),
      delegation: optionalStr(data.delegation, 'delegation'),
      ranking: intOrNull(data.ranking, 'ranking'),
      bib: int(data.bib, 'bib'),
      ...playerDetails(data),
    }),
  );
};
export const removeAllPlayers: RequestHandler = (request, response) => {
  response.json(service.removeAllPlayers(id(request)));
};

export const removePlayer: RequestHandler = (request, response) => {
  response.json(service.removePlayer(id(request), playerId(request)));
};

const pairId = (request: Request) => textParam(request, 'pairId');

/**
 * A pair made by hand: { modality: "Dobles" | "Dobles mixtos", playerIds: [a, b], category? }
 * (without category: the older of the two players' own ones).
 */
export const addPair: RequestHandler = (request, response) => {
  const data = body(request);
  response
    .status(201)
    .json(
      service.addPair(
        id(request),
        str(data.modality, 'modality'),
        strList(data.playerIds, 'playerIds'),
        pairCategory(data),
      ),
    );
};

/** The category chosen for a pair ({ category }), or undefined to keep / work it out. */
function pairCategory(data: Record<string, unknown>): string | undefined {
  return data.category === undefined || data.category === null
    ? undefined
    : str(data.category, 'category');
}

/**
 * Changes a pair's players and/or category: { playerIds: [a, b], category? } (a replacement,
 * once in the bracket).
 */
export const updatePair: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.updatePair(
      id(request),
      pairId(request),
      strList(data.playerIds, 'playerIds'),
      pairCategory(data),
    ),
  );
};

export const removePair: RequestHandler = (request, response) => {
  response.json(service.removePair(id(request), pairId(request)));
};

/** Forms the pairs the registered players' DB/DX labels give (those without a pair yet). */
export const formLabelPairs: RequestHandler = (request, response) => {
  response.json(service.formLabelPairs(id(request)));
};

const teamId = (request: Request) => textParam(request, 'teamId');

/**
 * A team made by hand: { playerIds: [2 to 4 ids], category? } (without category: the oldest of
 * its players' own ones).
 */
export const addTeam: RequestHandler = (request, response) => {
  const data = body(request);
  response
    .status(201)
    .json(service.addTeam(id(request), strList(data.playerIds, 'playerIds'), pairCategory(data)));
};

/** Changes a team's players and/or category: { playerIds, category? }. */
export const updateTeam: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.updateTeam(
      id(request),
      teamId(request),
      strList(data.playerIds, 'playerIds'),
      pairCategory(data),
    ),
  );
};

export const removeTeam: RequestHandler = (request, response) => {
  response.json(service.removeTeam(id(request), teamId(request)));
};

/** Forms the teams the registered players' TEAM codes give (those in no team yet). */
export const formLabelTeams: RequestHandler = (request, response) => {
  response.json(service.formLabelTeams(id(request)));
};

/** Rows of the spreadsheet: a list of rows, each a list of cell texts. */
function rowsOf(value: unknown): string[][] {
  if (
    !Array.isArray(value) ||
    !value.every((row) => Array.isArray(row) && row.every((cell) => typeof cell === 'string'))
  ) {
    throw new HttpError(400, '«rows» debe ser una lista de filas (listas de textos).');
  }
  return value;
}

/**
 * Imports players from a spreadsheet: { rows } (cells of the first sheet, read by the
 * frontend) or { text } (a pasted list). With { dryRun: true } it only reads them and
 * returns what would be imported, with every problem found.
 */
export const importPlayers: RequestHandler = (request, response) => {
  const data = body(request);
  const rows = data.rows === undefined ? textToRows(str(data.text, 'text')) : rowsOf(data.rows);
  const map = categoryMapOf(data.categoryMap);
  const codes = codeMapOf(data.codeMap);
  const leagues = leagueMapOf(data.leagueMap);
  if (data.dryRun === true) {
    response.json(service.previewImport(id(request), rows, map, codes, leagues));
    return;
  }
  response.status(201).json(service.importPlayers(id(request), rows, map, codes, leagues));
};

/** Most files, players and rows one request may send (far above a national open). */
const MAX_SHEET_FILES = 50;
const MAX_SHEET_ROWS = 5000;

const record = (value: unknown, field: string): Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new HttpError(400, `«${field}» debe ser un objeto.`);
  }
  return value as Record<string, unknown>;
};

const list = (value: unknown, field: string, max: number): unknown[] => {
  if (!Array.isArray(value)) throw new HttpError(400, `«${field}» debe ser una lista.`);
  if (value.length > max) {
    throw new HttpError(400, `«${field}» admite hasta ${String(max)} elementos.`);
  }
  return value;
};

/** { files: [{ name, players: [...], entries: [...] }] } as the frontend reads the files. */
function sheetFilesOf(value: unknown): service.SheetFile[] {
  return list(value, 'files', MAX_SHEET_FILES).map((item, index) => {
    const file = record(item, `files[${String(index)}]`);
    return {
      name: str(file.name, 'name').slice(0, 200),
      players: list(file.players, 'players', MAX_SHEET_ROWS).map((entry) => {
        const player = record(entry, 'players[]');
        return {
          ref: int(player.ref, 'ref'),
          row: int(player.row, 'row'),
          document: strOrNull(player.document, 'document'),
          name: str(player.name, 'name'),
          league: optionalStr(player.league, 'league'),
          code: strOrNull(player.code, 'code'),
          gender: strOrNull(player.gender, 'gender'),
          ranking: intOrNull(player.ranking, 'ranking'),
          category: strOrNull(player.category, 'category'),
        };
      }),
      entries: list(file.entries, 'entries', MAX_SHEET_ROWS).map((entry) => {
        const row = record(entry, 'entries[]');
        return {
          competition: str(row.competition, 'competition'),
          refs: list(row.refs, 'refs', 8).map((ref) => int(ref, 'refs')),
          where: str(row.where, 'where').slice(0, 200),
        };
      }),
    };
  });
}

/**
 * The leagues' registration files (the tournament's template): { files, dryRun? }. The
 * preview answers what it would do; the import (201) also brings the view.
 */
export const importSheets: RequestHandler = (request, response) => {
  const data = body(request);
  const dryRun = data.dryRun === true;
  const result = service.importSheets(id(request), sheetFilesOf(data.files), dryRun);
  response.status(dryRun ? 200 : 201).json(result);
};

/** { "Carmen de viboral": "El Carmen de Viboral" } — league of the file → the league it is. */
function leagueMapOf(value: unknown): service.LeagueMap {
  if (value === undefined || value === null) return {};
  if (
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.values(value).every((league) => typeof league === 'string')
  ) {
    throw new HttpError(400, '«leagueMap» debe ser un objeto { liga del archivo: liga }.');
  }
  return value;
}

/** { "ANGELÓPOLIS": "ANG" } — invalid code of the file → the code written for it. */
function codeMapOf(value: unknown): service.CodeMap {
  if (value === undefined || value === null) return {};
  if (
    typeof value !== 'object' ||
    Array.isArray(value) ||
    !Object.values(value).every((code) => typeof code === 'string')
  ) {
    throw new HttpError(400, '«codeMap» debe ser un objeto { código del archivo: código }.');
  }
  return value;
}

/** { "JUVENIL": "U19", "PREJUVENIL": null } — file category → tournament category or null. */
function categoryMapOf(value: unknown): service.CategoryMap {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(
      400,
      '«categoryMap» debe ser un objeto { categoría del archivo: categoría }.',
    );
  }
  const map: service.CategoryMap = {};
  for (const [from, to] of Object.entries(value as Record<string, unknown>)) {
    if (to !== null && typeof to !== 'string') {
      throw new HttpError(400, '«categoryMap»: cada valor debe ser una categoría o null.');
    }
    map[from] = to;
  }
  return map;
}

export const previewGroupDraw: RequestHandler = (request, response) => {
  const size = Number(request.query.tamano);
  if (!Number.isInteger(size)) throw new HttpError(400, '«tamano» debe ser un número entero.');
  response.json(service.previewGroupDraw(id(request), category(request), size));
};

export const drawGroups: RequestHandler = (request, response) => {
  const groupSize = int(body(request).groupSize, 'groupSize');
  response.json(service.drawTournamentGroups(id(request), category(request), groupSize));
};

export const deleteGroupDraw: RequestHandler = (request, response) => {
  response.json(service.deleteGroupDraw(id(request), category(request)));
};

export const setGroupPlayers: RequestHandler = (request, response) => {
  const { playerIds } = body(request);
  if (!Array.isArray(playerIds) || !playerIds.every((value) => typeof value === 'string')) {
    throw new HttpError(400, '«playerIds» debe ser una lista de ids.');
  }
  response.json(
    service.setGroupPlayers(
      id(request),
      category(request),
      intParam(request, 'groupIndex'),
      playerIds,
    ),
  );
};

export const addGroup: RequestHandler = (request, response) => {
  const { playerIds } = body(request);
  if (!Array.isArray(playerIds) || !playerIds.every((value) => typeof value === 'string')) {
    throw new HttpError(400, '«playerIds» debe ser una lista de ids.');
  }
  response.status(201).json(service.addGroupByHand(id(request), category(request), playerIds));
};

export const setTieOrder: RequestHandler = (request, response) => {
  const { playerIds } = body(request);
  if (!Array.isArray(playerIds) || !playerIds.every((value) => typeof value === 'string')) {
    throw new HttpError(400, '«playerIds» debe ser una lista de ids (vacía para quitar el orden).');
  }
  response.json(
    service.setTieOrder(id(request), category(request), intParam(request, 'groupIndex'), playerIds),
  );
};

export const updateSet: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.updateSet(
      id(request),
      category(request),
      intParam(request, 'groupIndex'),
      intParam(request, 'matchIndex'),
      intParam(request, 'setIndex'),
      side(data.side, 'side'),
      intOrNull(data.value, 'value'),
    ),
  );
};

export const updateScore: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.updateScore(
      id(request),
      category(request),
      intParam(request, 'groupIndex'),
      intParam(request, 'matchIndex'),
      side(data.side, 'side'),
      intOrNull(data.value, 'value'),
    ),
  );
};

export const updateKnockoutScore: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.updateKnockoutScore(
      id(request),
      category(request),
      intParam(request, 'round'),
      intParam(request, 'matchIndex'),
      side(data.side, 'side'),
      intOrNull(data.value, 'value'),
    ),
  );
};

export const setWalkover: RequestHandler = (request, response) => {
  const { absent } = body(request);
  response.json(
    service.setWalkover(
      id(request),
      category(request),
      intParam(request, 'groupIndex'),
      intParam(request, 'matchIndex'),
      absent === null ? null : side(absent, 'absent'),
    ),
  );
};

export const drawNextGroupRound: RequestHandler = (request, response) => {
  response.json(service.drawNextGroupRound(id(request), category(request)));
};

export const deleteLastGroupRound: RequestHandler = (request, response) => {
  response.json(service.deleteLastGroupRound(id(request), category(request)));
};

export const drawKnockout: RequestHandler = (request, response) => {
  response.json(service.drawTournamentKnockout(id(request), category(request)));
};

function slotOf(value: unknown): BracketSlot {
  const data =
    typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
  if (data.kind === 'bye') return { kind: 'bye' };
  if (data.kind === 'qualifier') {
    const place = int(data.place, 'slot.place');
    if (place !== 1 && place !== 2) throw new HttpError(400, '«slot.place» debe ser 1 o 2.');
    return { kind: 'qualifier', place, groupIndex: int(data.groupIndex, 'slot.groupIndex') };
  }
  // A pair, in a bracket without groups.
  if (data.kind === 'entry') return { kind: 'entry', id: str(data.id, 'slot.id') };
  throw new HttpError(
    400,
    '«slot» debe ser { kind: "qualifier", place, groupIndex }, { kind: "entry", id } o { kind: "bye" }.',
  );
}

export const deleteKnockoutDraw: RequestHandler = (request, response) => {
  response.json(service.deleteKnockoutDraw(id(request), category(request)));
};

export const updateKnockoutSet: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.updateKnockoutSet(
      id(request),
      category(request),
      intParam(request, 'round'),
      intParam(request, 'matchIndex'),
      intParam(request, 'setIndex'),
      side(data.side, 'side'),
      intOrNull(data.value, 'value'),
    ),
  );
};

export const setKnockoutWalkover: RequestHandler = (request, response) => {
  const { absent } = body(request);
  response.json(
    service.setKnockoutWalkover(
      id(request),
      category(request),
      intParam(request, 'round'),
      intParam(request, 'matchIndex'),
      absent === null ? null : side(absent, 'absent'),
    ),
  );
};

/**
 * Day, time and table of a match: { phase: "groups", groupIndex, matchIndex } or
 * { phase: "knockout", round, matchIndex }, plus { date, time, table } (each null to clear).
 */
/** Which match: { phase: "groups", groupIndex, matchIndex } or { phase: "knockout", round, matchIndex }. */
function targetOf(data: Record<string, unknown>): service.ScheduleTarget {
  const phase = str(data.phase, 'phase');
  if (phase !== 'groups' && phase !== 'knockout') {
    throw new HttpError(400, '«phase» debe ser "groups" o "knockout".');
  }
  return phase === 'groups'
    ? {
        phase,
        groupIndex: int(data.groupIndex, 'groupIndex'),
        matchIndex: int(data.matchIndex, 'matchIndex'),
      }
    : { phase, round: int(data.round, 'round'), matchIndex: int(data.matchIndex, 'matchIndex') };
}

export const setMatchSchedule: RequestHandler = (request, response) => {
  const data = body(request);
  const target = targetOf(data);
  response.json(
    service.setMatchSchedule(id(request), category(request), target, {
      date: strOrNull(data.date, 'date'),
      time: strOrNull(data.time, 'time'),
      table: intOrNull(data.table, 'table'),
    }),
  );
};

/** The event's program (the whole grid), edited from a competition, and its code: { program, code }. */
/**
 * Cards and time-out of one side of a match: { phase: "groups", groupIndex, matchIndex } or
 * { phase: "knockout", round, matchIndex }, plus { side: 0 | 1, cards: [...] }, each card "TO"
 * or { card: "A", reason: "Lanzó la raqueta" }. In a team encounter, plus { game: 0-4 }: the
 * match of the encounter.
 */
export const setMatchCards: RequestHandler = (request, response) => {
  const data = body(request);
  const target = targetOf(data);
  const side = data.side;
  if (side !== 0 && side !== 1) throw new HttpError(400, '«side» debe ser 0 o 1.');
  const cards: unknown = data.cards;
  if (!Array.isArray(cards)) {
    throw new HttpError(400, '«cards» debe ser una lista de tarjetas (A, AR1, AR2, TO).');
  }
  const game = data.game === undefined || data.game === null ? undefined : int(data.game, 'game');
  response.json(
    service.setMatchCards(id(request), category(request), target, side, cards as unknown[], game),
  );
};

/** Player ids, or null to take them out. */
function idsOrNull(value: unknown, label: string): string[] | null {
  return value === null ? null : strList(value, label);
}

/**
 * The lineup one team handed in for an encounter: { phase, groupIndex | round, matchIndex,
 * side, players: [A, B, C] | null } (player ids in position order).
 */
export const setEncounterLineup: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.setEncounterLineup(
      id(request),
      category(request),
      targetOf(data),
      side(data.side, 'side'),
      idsOrNull(data.players, 'players'),
    ),
  );
};

/** Who plays the doubles for one team: { …target, side, players: [id, id] | null }. */
export const setEncounterDoubles: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.setEncounterDoubles(
      id(request),
      category(request),
      targetOf(data),
      side(data.side, 'side'),
      idsOrNull(data.players, 'players'),
    ),
  );
};

/**
 * The toss of an encounter: which team (side of the match) is ABC: { …target, abc: 0 | 1 |
 * null }.
 */
export const setEncounterToss: RequestHandler = (request, response) => {
  const data = body(request);
  const abc = data.abc;
  if (abc !== 0 && abc !== 1 && abc !== null) {
    throw new HttpError(400, '«abc» debe ser 0, 1 o null (el equipo que es ABC).');
  }
  response.json(service.setEncounterToss(id(request), category(request), targetOf(data), abc));
};

/**
 * Copa olímpica: who plays «A o B» (the ABC team, match 4) or «X o Y» (the XYZ team, match 5)
 * for one side of the match: { …target, side, player: id | null }.
 */
export const setEncounterChosen: RequestHandler = (request, response) => {
  const data = body(request);
  const player = data.player;
  if (player !== null && typeof player !== 'string') {
    throw new HttpError(400, '«player» debe ser el id de un jugador o null.');
  }
  response.json(
    service.setEncounterChosen(
      id(request),
      category(request),
      targetOf(data),
      side(data.side, 'side'),
      player,
    ),
  );
};

/** One set of one match of an encounter: { …target, side, value }. */
export const setEncounterGameSet: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.setEncounterGameSet(
      id(request),
      category(request),
      targetOf(data),
      intParam(request, 'game'),
      intParam(request, 'setIndex'),
      side(data.side, 'side'),
      intOrNull(data.value, 'value'),
    ),
  );
};

/** The final score in sets of one match of an encounter: { …target, side, value }. */
export const setEncounterGameScore: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.setEncounterGameScore(
      id(request),
      category(request),
      targetOf(data),
      intParam(request, 'game'),
      side(data.side, 'side'),
      intOrNull(data.value, 'value'),
    ),
  );
};

/** Walkover in one match of an encounter: { …target, absent: 0 | 1 | null }. */
export const setEncounterGameWalkover: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    service.setEncounterGameWalkover(
      id(request),
      category(request),
      targetOf(data),
      intParam(request, 'game'),
      data.absent === null ? null : side(data.absent, 'absent'),
    ),
  );
};

export const saveProgram: RequestHandler = (request, response) => {
  const data = body(request);
  response.json(
    programService.saveProgram(id(request), category(request), data.program, data.code),
  );
};

export const moveKnockoutSlot: RequestHandler = (request, response) => {
  response.json(
    service.moveKnockoutSlot(
      id(request),
      category(request),
      intParam(request, 'position'),
      slotOf(body(request).slot),
    ),
  );
};

// Tournament actions: validate, apply the rules (domain/) and save (repositories/).
// Every action returns the updated view, so the frontend always shows the server's state.

import {
  addGroup,
  anyResults,
  computeGroupTable,
  countFinished,
  DEFAULT_GROUP_SIZE,
  DEFAULT_RULES,
  drawGroups,
  emptySets,
  ENCOUNTER_GAMES,
  groupCountFor,
  locatePlayer,
  matchCount,
  matchKey,
  MAX_GROUP_SIZE,
  MIN_GROUP_SIZE,
  pairingsFor,
  replaceGroupPlayers,
  setsToWin,
  summarizeMatch,
  type Group,
  type GroupRules,
  type MatchResult,
  type Results,
  type Scoring,
  type TeamLineup,
} from '../domain/groupStage.ts';
import {
  drawDirectKnockout,
  drawKnockout,
  drawWarnings,
  isFixedSeedPosition,
  isFixedSeedSlot,
  knockoutMatchKey,
  moveSlot,
  slotKey,
  type BracketSlot,
  type Entrant,
  type KnockoutDraw,
} from '../domain/knockout.ts';
import {
  drawNextRound,
  groupRoundName,
  isFinalRound,
  nextRoundGroupCount,
  roundQualifiers,
  splitRounds,
  storedRoundAt,
  type StoredRound,
} from '../domain/groupRounds.ts';
import { leagueSortKey, leaguesLookAlike } from '../domain/leagueNames.ts';
import { pairGenderProblem, pairsFromLabels, type LabeledPair } from '../domain/pairs.ts';
import { readPlayerRows } from '../domain/playerImport.ts';
import { withMovedCompetitions } from '../domain/program.ts';
import {
  categoriesOf,
  delegationCodeConflict,
  delegationCodeOf,
  documentOf,
  INDIVIDUAL_ONLY,
  isTeam,
  MAX_CODE_LENGTH,
  nameKey,
  nextFreeBib,
  PAIR_MODALITIES,
  participantName,
  sortByRanking,
  TEAM_MODALITY,
  withOwnCategory,
  type Gender,
  type NewPlayer,
  type Pair,
  type PairModality,
  type Participant,
  type Player,
  type PlayerModalities,
  type Team,
} from '../domain/players.ts';
import {
  DEFAULT_TEAM_SYSTEM,
  chosenProblem,
  doublesProblem,
  lettersOf,
  encounterPlayers,
  isTeamSystem,
  lineupProblem,
  TEAM_SYSTEM_NAME,
  teamProblem,
  teamsFromLabels,
  teamSize,
  type LabeledTeam,
  type TeamSystem,
} from '../domain/teams.ts';
import { HttpError } from '../httpError.ts';
import {
  allScopes,
  commitScope,
  competitionKey,
  competitionOfPair,
  competitionOfPlayer,
  competitionOfTeam,
  competitionsOf,
  competitionsOfPlayer,
  DEFAULT_PROGRAM_MINUTES,
  DIRECT_TEAMS,
  directEntrants,
  DIVISIONS,
  formatLocked,
  gameCardKey,
  groupEntrants,
  INDIVIDUAL,
  isDirectKnockout,
  isFreeCategory,
  nameTeams,
  playsDirect,
  playsGroupRounds,
  playsRoundRobin,
  ROUND_ROBIN_MAX_PLAYERS,
  teamDivisions,
  teamRankedOf,
  type Competition,
  MATCH_CARDS,
  scheduleKey,
  type GivenCard,
  type MatchCard,
  type MatchCards,
  scopeOf,
  type Division,
  type CategoryScope,
  type MatchSchedule,
  type Tournament,
  type TournamentSettings,
} from '../models/tournament.ts';
import * as catalog from '../db/catalog.ts';
import {
  countTournaments,
  deleteTournament as removeTournament,
  findTournament,
  listTournaments as findAllTournaments,
  saveTournament,
  slugTaken,
} from '../repositories/tournament.repository.ts';
import {
  drawPreview,
  knockoutMatchAt,
  knockoutMatchLocked,
  knockoutRoundsOf,
  knockoutRulesOf,
  slotPlayerOf,
  tournamentView,
  type DrawPreview,
  type TournamentView,
} from './tournament.view.ts';

function load(tournamentId: string): Tournament {
  const tournament = findTournament(tournamentId);
  if (!tournament) throw new HttpError(404, 'Torneo no encontrado.');
  return tournament;
}

function save(tournament: Tournament): TournamentView {
  saveTournament(tournament);
  return tournamentView(tournament);
}

/** A category's competition, to change it (written back with saveScope). */
function loadScope(
  tournamentId: string,
  category: string,
): { tournament: Tournament; scope: CategoryScope; competition: Competition } {
  const tournament = load(tournamentId);
  const competition = competitionsOf(tournament.settings).find(
    (candidate) => candidate.key === category,
  );
  if (!competition) {
    throw new HttpError(404, `El torneo no tiene la competencia «${category}».`);
  }
  return { tournament, scope: scopeOf(tournament, category), competition };
}

function saveScope(tournament: Tournament, scope: CategoryScope): TournamentView {
  commitScope(tournament, scope);
  return save(tournament);
}

function hasResults(scope: CategoryScope): boolean {
  return anyResults(scope.results);
}

function knockoutStarted(scope: CategoryScope): boolean {
  return anyResults(scope.knockoutResults);
}

function thirdPlaceStarted(scope: CategoryScope): boolean {
  return knockoutRoundsOf(scope)?.thirdPlace?.summary.started ?? false;
}

/** Results entered in any category (rules are shared by every category). */
function anyCategory(tournament: Tournament, test: (scope: CategoryScope) => boolean): boolean {
  return allScopes(tournament).some(test);
}

/** Once the bracket has results, the groups (who qualified) must stay as they are. */
function requireGroupStageOpen(scope: CategoryScope): void {
  if (knockoutStarted(scope)) {
    throw new HttpError(
      409,
      'Las llaves ya tienen resultados: los grupos y sus resultados no se pueden cambiar.',
    );
  }
}

function requireGroups(scope: CategoryScope) {
  if (!scope.groups) throw new HttpError(409, 'Primero sortea los grupos.');
  return scope.groups;
}

/**
 * «Grupos sucesivos»: only the last round drawn can change (its groups, results and ties);
 * the earlier ones decided who plays it. Other competitions have a single round.
 */
function requireLastRound(scope: CategoryScope, groupIndex: number): void {
  if (!playsGroupRounds(scope) || !scope.groups) return;
  const rounds = splitRounds(scope.groups, {});
  const last = rounds.at(-1);
  const round = storedRoundAt(rounds, groupIndex);
  if (last && round && round !== last) {
    throw new HttpError(
      409,
      `La ${groupRoundName(last.number - 1)} ya está sorteada: bórrala para cambiar la ${groupRoundName(round.number - 1)}.`,
    );
  }
}
export function getTournament(tournamentId: string): TournamentView {
  return tournamentView(load(tournamentId));
}

/* ---------- Settings ---------- */

/**
 * What the creation wizard and Configuración send: the name plus every setting (flat).
 * Fields marked optional keep their current value when left out (or the default when
 * creating).
 */
export interface SettingsUpdate {
  name: string;
  sport: string;
  format: string;
  modalities: string[];
  categories: string[];
  /** Masculino/Femenino, or Mixto alone. Left out: keeps the current ones. */
  divisions?: string[];
  startDate: string | null;
  endDate: string | null;
  location: string;
  tables: number;
  defaultGroupSize: number;
  qualifiersPerGroup?: number;
  seeded: boolean;
  scoring?: Scoring;
  setsPerMatch: number;
  /** Always 11 (fixed); optional, kept for clients that still send it. */
  gamePoints?: number;
  /** Always 2 (fixed); optional, kept for clients that still send it. */
  winMargin?: number;
  knockoutSetsPerMatch: number;
  thirdPlaceMatch?: boolean;
  pointsWin: number;
  pointsLoss: number;
  pointsWalkover: number;
  /** How team encounters are played (Equipos). Left out: keeps the current one. */
  teamSystem?: string;
}

/** Settings of a brand-new tournament, before the wizard's values are applied. */
const NEW_TOURNAMENT_SETTINGS: TournamentSettings = {
  sport: 'Tenis de mesa',
  format: 'Grupos + eliminación',
  modalities: ['Individual'],
  categories: [],
  divisions: ['Masculino', 'Femenino'],
  startDate: null,
  endDate: null,
  location: '',
  tables: 1,
  defaultGroupSize: DEFAULT_GROUP_SIZE,
  qualifiersPerGroup: 2,
  seeded: true,
  groupRules: DEFAULT_RULES,
  knockoutSetsPerMatch: 5,
  thirdPlaceMatch: false,
  teamSystem: DEFAULT_TEAM_SYSTEM,
};

const MAX_TEXT = 100;
const MAX_TABLES = 100;
const MESSAGE_TABLES = `La cantidad de mesas debe ser un número entero de 1 a ${String(MAX_TABLES)}.`;
const MAX_NAMES = 30;

function text(value: string, label: string, required = false): string {
  const trimmed = value.trim();
  if (required && trimmed === '') throw new HttpError(400, `Escribe ${label}.`);
  if (trimmed.length > MAX_TEXT) {
    throw new HttpError(400, `${label} admite hasta ${String(MAX_TEXT)} caracteres.`);
  }
  return trimmed;
}

/** Divisions by gender: "Masculino" and/or "Femenino", or "Mixto" alone. */
function divisionsOf(values: string[]): Division[] {
  const chosen = DIVISIONS.filter((division) => values.includes(division));
  if (chosen.length === 0 || chosen.length !== new Set(values).size) {
    throw new HttpError(400, 'Elige la rama: Masculino, Femenino o Mixto.');
  }
  if (chosen.includes('Mixto') && chosen.length > 1) {
    throw new HttpError(400, 'La rama Mixto va sola: en ella juegan hombres y mujeres juntos.');
  }
  return chosen;
}

const genderName = (player: Pick<Player, 'gender'>) =>
  player.gender === 'F' ? 'femenino' : player.gender === 'M' ? 'masculino' : 'sin género';

/** A list of catalog names (modalities, categories): trimmed, without repeats, at least one. */
function names(values: string[], label: string): string[] {
  const cleaned = [...new Set(values.map((value) => value.trim()).filter(Boolean))];
  if (cleaned.length === 0) throw new HttpError(400, `Elige al menos una ${label}.`);
  if (cleaned.length > MAX_NAMES || cleaned.some((value) => value.length > MAX_TEXT)) {
    throw new HttpError(400, `Hay demasiadas ${label}s o alguna es demasiado larga.`);
  }
  return cleaned;
}

function intIn(value: number, min: number, max: number, message: string): number {
  if (!Number.isInteger(value) || value < min || value > max) throw new HttpError(400, message);
  return value;
}

function isoDate(value: string | null, label: string): string | null {
  if (value === null || value.trim() === '') return null;
  const date = new Date(`${value}T00:00:00Z`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(date.getTime())) {
    throw new HttpError(400, `La ${label} no es una fecha válida (AAAA-MM-DD).`);
  }
  if (date.toISOString().slice(0, 10) !== value) {
    throw new HttpError(400, `La ${label} no existe en el calendario.`);
  }
  return value;
}

function bestOf(value: number, label: string): number {
  if (!Number.isInteger(value) || value < 1 || value > 9 || value % 2 === 0) {
    throw new HttpError(400, `${label}: los partidos son al mejor de 1, 3, 5, 7 o 9 sets.`);
  }
  return value;
}

/**
 * Checks every setting and returns the tournament's new name and settings. Match rules
 * (sets per match, scoring mode, points per set, margin) can't change once results are
 * entered, since they decide who won each match already played.
 */
function checkedSettings(
  tournament: Tournament,
  update: SettingsUpdate,
): { name: string; settings: TournamentSettings } {
  const current = tournament.settings;

  const name = text(update.name, 'el nombre del torneo', true);
  const startDate = isoDate(update.startDate, 'fecha de inicio');
  if (startDate === null) throw new HttpError(400, 'Elige la fecha de inicio.');
  const endDate = isoDate(update.endDate, 'fecha de fin');
  if (endDate && endDate < startDate) {
    throw new HttpError(400, 'La fecha de fin no puede ser anterior a la de inicio.');
  }
  const tables = intIn(update.tables, 1, MAX_TABLES, MESSAGE_TABLES);

  const defaultGroupSize = intIn(
    update.defaultGroupSize,
    MIN_GROUP_SIZE,
    MAX_GROUP_SIZE,
    `Los grupos deben ser de ${String(MIN_GROUP_SIZE)} a ${String(MAX_GROUP_SIZE)} jugadores.`,
  );
  const qualifiersPerGroup = update.qualifiersPerGroup ?? current.qualifiersPerGroup;
  if (qualifiersPerGroup !== 1 && qualifiersPerGroup !== 2) {
    throw new HttpError(400, 'Clasifican 1 o 2 jugadores por grupo.');
  }
  if (
    qualifiersPerGroup !== current.qualifiersPerGroup &&
    anyCategory(tournament, (scope) => scope.groups !== null && knockoutStarted(scope))
  ) {
    throw new HttpError(
      409,
      'Las llaves ya tienen resultados: los clasificados por grupo no se pueden cambiar.',
    );
  }

  // "points" or "sets" (the controller already checked it).
  const scoring = update.scoring ?? current.groupRules.scoring;
  const setsPerMatch = bestOf(update.setsPerMatch, 'Fase de grupos');
  const knockoutSetsPerMatch = bestOf(update.knockoutSetsPerMatch, 'Llaves');
  // Fixed by the rules of table tennis: sets to 11 with a 2-point lead. They may be left
  // out; sent, they must be those.
  const { gamePoints, winMargin } = DEFAULT_RULES;
  if (
    (update.gamePoints !== undefined && update.gamePoints !== gamePoints) ||
    (update.winMargin !== undefined && update.winMargin !== winMargin)
  ) {
    throw new HttpError(
      400,
      `Los sets son a ${String(gamePoints)} puntos con ${String(winMargin)} de diferencia (regla del tenis de mesa): no se pueden cambiar.`,
    );
  }

  const pointsWin = intIn(update.pointsWin, 0, 99, 'Los puntos por victoria van de 0 a 99.');
  const pointsLoss = intIn(update.pointsLoss, 0, 99, 'Los puntos por derrota van de 0 a 99.');
  const pointsWalkover = intIn(update.pointsWalkover, 0, 99, 'Los puntos por W.O. van de 0 a 99.');
  if (pointsWin <= pointsLoss) {
    throw new HttpError(400, 'La victoria debe dar más puntos que la derrota.');
  }
  if (pointsWalkover > pointsLoss) {
    throw new HttpError(400, 'El W.O. no puede dar más puntos que una derrota jugada.');
  }

  const rules = current.groupRules;
  const rulesChanged = setsPerMatch !== rules.setsPerMatch || scoring !== rules.scoring;
  if (
    rulesChanged &&
    anyCategory(tournament, (scope) => hasResults(scope) || knockoutStarted(scope))
  ) {
    throw new HttpError(
      409,
      'Ya hay resultados cargados: los sets por partido y la forma de cargar resultados no se pueden cambiar.',
    );
  }
  if (
    knockoutSetsPerMatch !== current.knockoutSetsPerMatch &&
    anyCategory(tournament, knockoutStarted)
  ) {
    throw new HttpError(
      409,
      'Las llaves ya tienen resultados: los sets por partido de las llaves no se pueden cambiar.',
    );
  }

  const thirdPlaceMatch = update.thirdPlaceMatch ?? current.thirdPlaceMatch;
  if (thirdPlaceMatch !== current.thirdPlaceMatch && anyCategory(tournament, thirdPlaceStarted)) {
    throw new HttpError(
      409,
      'El partido por el 3.er puesto ya tiene resultados: bórralos para quitarlo.',
    );
  }

  const categories = names(update.categories, 'categoría');
  const divisions = divisionsOf(update.divisions ?? current.divisions);
  const sport = text(update.sport, 'el deporte', true);
  const format = text(update.format, 'el formato', true);
  if (format !== current.format && formatLocked(tournament)) {
    throw new HttpError(
      409,
      'El individual ya tiene sorteo: el formato del torneo no se puede cambiar.',
    );
  }
  const modalities = names(update.modalities, 'modalidad');
  // Every competition that goes away must have nothing drawn; every individual player must
  // still have a competition (their category, and their gender's division unless it is
  // mixed), and so must every pair (its modality, category and division).
  const next = { ...current, modalities, categories, divisions };
  const keys = new Set(competitionsOf(next).map((competition) => competition.key));
  const moves = movedStages(current.divisions, divisions, categories);
  for (const scope of allScopes(tournament)) {
    const kept = keys.has(scope.category) || keys.has(moves.get(scope.category) ?? '');
    if (!kept && scope.groups) {
      throw new HttpError(
        409,
        `«${scope.category}» ya tiene grupos sorteados: no se puede quitar esa categoría o rama.`,
      );
    }
    if (!kept && scope.knockout) {
      throw new HttpError(
        409,
        `«${scope.category}» ya tiene la llave sorteada: no se puede quitar esa modalidad, categoría o rama.`,
      );
    }
  }
  const homeless = tournament.players.find(
    (player) => player.modalities.individual && !competitionOfPlayer(next, player),
  );
  if (homeless) {
    throw new HttpError(
      409,
      `${homeless.name} (${homeless.category ?? 'sin categoría'}, ${genderName(homeless)}) se quedaría sin competencia: elimínalo o cámbialo antes de quitar esa modalidad, categoría o rama.`,
    );
  }
  const pairHomeless = tournament.pairs.find((pair) => !competitionOfPair(next, pair));
  if (pairHomeless) {
    throw new HttpError(
      409,
      `La pareja ${participantName(pairHomeless)} (${pairHomeless.modality}, ${pairHomeless.category}) se quedaría sin competencia: sepárala antes de quitar esa modalidad, categoría o rama.`,
    );
  }
  const teamSystem = checkedTeamSystem(tournament, update.teamSystem);
  const teamHomeless = tournament.teams.find((team) => !competitionOfTeam(next, team));
  if (teamHomeless) {
    throw new HttpError(
      409,
      `El equipo ${teamHomeless.name} (${teamHomeless.category}) se quedaría sin competencia: disuélvelo antes de quitar esa modalidad, categoría o rama.`,
    );
  }
  checkCatalog(sport, format, modalities, categories);
  return {
    name,
    settings: {
      sport,
      format,
      modalities,
      categories,
      divisions,
      startDate,
      endDate,
      location: text(update.location, 'El lugar'),
      tables,
      defaultGroupSize,
      qualifiersPerGroup,
      seeded: update.seeded,
      groupRules: {
        setsPerMatch,
        scoring,
        gamePoints,
        winMargin,
        points: { win: pointsWin, loss: pointsLoss, walkover: pointsWalkover },
      },
      knockoutSetsPerMatch,
      thirdPlaceMatch,
      teamSystem,
    },
  };
}

/**
 * The team system, checked: it can't change once a team competition has its groups drawn
 * (encounters are played by it), nor when a team wouldn't have the players it asks for.
 */
function checkedTeamSystem(tournament: Tournament, value: string | undefined): TeamSystem {
  const current = tournament.settings.teamSystem;
  if (value === undefined || value === current) return current;
  if (!isTeamSystem(value)) {
    throw new HttpError(400, 'El sistema de equipos es olímpico, olímpico modificado o Corbillon.');
  }
  if (
    anyCategory(
      tournament,
      (scope) => scope.modality === TEAM_MODALITY && (scope.groups !== null || !!scope.knockout),
    )
  ) {
    throw new HttpError(
      409,
      'Ya hay equipos sorteados: el sistema de juego de los encuentros no se puede cambiar.',
    );
  }
  const misfit = tournament.teams.find((team) => teamProblem(value, team.members) !== null);
  if (misfit) {
    throw new HttpError(
      409,
      `El equipo ${misfit.name}: ${teamProblem(value, misfit.members) ?? ''} Cámbialo antes de pasar a ${TEAM_SYSTEM_NAME[value]}.`,
    );
  }
  return value;
}

/**
 * Sport, format and modalities must be in their catalogs and available (the others are shown
 * as coming soon); the categories, the sport's.
 */
function checkCatalog(
  sport: string,
  format: string,
  modalities: string[],
  categories: string[],
): void {
  const chosen = catalog.findSport(sport);
  if (!chosen?.available) throw new HttpError(400, `«${sport}» no es un deporte disponible.`);
  if (!catalog.findFormat(format)?.available) {
    throw new HttpError(400, `«${format}» no es un formato disponible.`);
  }
  const modality = modalities.find((name) => !catalog.findModality(name)?.available);
  if (modality !== undefined) {
    throw new HttpError(400, `«${modality}» no es una modalidad disponible.`);
  }
  const category = categories.find((name) => !catalog.findCategory(chosen.id, name));
  if (category !== undefined) {
    throw new HttpError(400, `«${category}» no es una categoría de ${sport}.`);
  }
}

/**
 * Draws that move when a tournament with a single division changes to another single one
 * (Masculino → Mixto, Mixto → Femenino…): old competition key → new key, for each category.
 * Its players are the same (a player who wouldn't fit the new division is refused before),
 * so its groups, results and bracket stay. With two divisions there is nothing to move:
 * Masculino and Femenino are separate draws that can't become one.
 */
function movedStages(
  previous: Division[],
  next: Division[],
  categories: string[],
): Map<string, string> {
  const moves = new Map<string, string>();
  const from = previous.at(0);
  const to = next.at(0);
  if (previous.length !== 1 || next.length !== 1 || !from || !to || from === to) return moves;
  // Individual and Dobles have divisions; Dobles mixtos is always "Mixto", and Libre too.
  for (const modality of [INDIVIDUAL, 'Dobles'] as const) {
    for (const category of categories.filter((name) => !isFreeCategory(name))) {
      moves.set(competitionKey(modality, category, from), competitionKey(modality, category, to));
    }
  }
  return moves;
}

/** Saves Configuración (see checkedSettings for what can't change once there are results). */
export function updateSettings(tournamentId: string, update: SettingsUpdate): TournamentView {
  const tournament = load(tournamentId);
  const previous = tournament.settings;
  const { name, settings } = checkedSettings(tournament, update);
  tournament.name = name;
  tournament.settings = settings;

  // A single division changed for another (Masculino → Mixto…): each draw moves with it.
  const moves = movedStages(previous.divisions, settings.divisions, settings.categories);
  // Competitions taken out (with nothing drawn) lose their (empty) draw.
  const keys = new Set(competitionsOf(settings).map((competition) => competition.key));
  tournament.stages = Object.fromEntries(
    Object.entries(tournament.stages)
      .map(([key, stage]) => [moves.get(key) ?? key, stage] as const)
      .filter(([key]) => keys.has(key)),
  );
  // Its cells in the program and its code move with it too.
  tournament.program = withMovedCompetitions(tournament.program, moves);
  tournament.eventCodes = Object.fromEntries(
    Object.entries(tournament.eventCodes)
      .map(([key, code]) => [moves.get(key) ?? key, code] as const)
      .filter(([key]) => keys.has(key)),
  );
  for (const scope of allScopes(tournament)) {
    // No results yet: empty scoresheets must match the (possibly new) rules.
    const rules = settings.groupRules;
    if (
      rules.setsPerMatch !== previous.groupRules.setsPerMatch ||
      rules.scoring !== previous.groupRules.scoring
    ) {
      scope.results = {};
      scope.knockoutResults = {};
    }
    if (settings.knockoutSetsPerMatch !== previous.knockoutSetsPerMatch) {
      scope.knockoutResults = {};
    }
    // The bracket is drawn for a number of qualifiers: a new number needs a new draw (a
    // bracket without groups, of pairs, stays).
    const fromGroups = scope.knockout?.slots.some((slot) => slot.kind === 'qualifier') ?? false;
    if (settings.qualifiersPerGroup !== previous.qualifiersPerGroup && fromGroups) {
      scope.knockout = null;
      scope.knockoutResults = {};
    }
    // Turned off with nothing entered: drop its (empty) scoresheet, if any.
    const rounds = scope.knockout ? Math.log2(scope.knockout.size) : 0;
    if (!settings.thirdPlaceMatch && rounds >= 2) {
      const key = knockoutMatchKey(rounds - 1, 1);
      scope.knockoutResults = Object.fromEntries(
        Object.entries(scope.knockoutResults).filter(([candidate]) => candidate !== key),
      );
    }
    if (tournament.stages[scope.category]) commitScope(tournament, scope);
  }
  return save(tournament);
}
/** URL-friendly id from the name ("Open Nacional 2026" → "open-nacional-2026"), unique. */
async function newTournamentId(name: string): Promise<string> {
  const base =
    name
      .normalize('NFD')
      .replace(/\p{Diacritic}/gu, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .slice(0, 60)
      .replace(/^-+|-+$/g, '') || 'torneo';
  let id = base;
  for (let copy = 2; await slugTaken(id); copy++) id = `${base}-${String(copy)}`;
  return id;
}

/**
 * Creates a tournament with every setting from the creation wizard (no players yet), owned by
 * the organizer who creates it.
 */
export async function createTournament(
  input: SettingsUpdate,
  ownerId: string,
): Promise<TournamentView> {
  if ((await countTournaments(ownerId)) >= MAX_TOURNAMENTS) {
    throw new HttpError(
      400,
      `Puedes tener hasta ${String(MAX_TOURNAMENTS)} torneos: borra alguno que ya no uses para crear otro.`,
    );
  }
  const draft: Tournament = {
    id: '',
    name: '',
    ownerId,
    settings: structuredClone(NEW_TOURNAMENT_SETTINGS),
    players: [],
    pairs: [],
    teams: [],
    stages: {},
    program: { days: [], minutes: { ...DEFAULT_PROGRAM_MINUTES } },
    eventCodes: {},
  };
  const { name, settings } = checkedSettings(draft, input);
  return save({ ...draft, id: await newTournamentId(name), name, settings });
}

/** One line of "Mis torneos". */
export interface TournamentSummary {
  id: string;
  name: string;
  sport: string;
  format: string;
  modalities: string[];
  categories: string[];
  /** The tournament's divisions (its cards show them in their colours). */
  divisions: Division[];
  startDate: string | null;
  registered: number;
}

/** An organizer's tournaments ("Mis torneos"). */
export async function listTournaments(ownerId: string): Promise<TournamentSummary[]> {
  return (await findAllTournaments(ownerId)).map((listing) => ({
    id: listing.slug,
    name: listing.name,
    sport: catalog.sportName(listing.sportId),
    format: catalog.formatName(listing.formatId),
    modalities: listing.modalityIds.map(catalog.modalityName),
    // One competition per category and division: each category once, in order.
    categories: [...new Set(listing.categoryIds.map(catalog.categoryName))],
    divisions: listing.divisions,
    startDate: listing.startDate,
    registered: listing.registered,
  }));
}

export function deleteTournament(tournamentId: string): void {
  if (!removeTournament(tournamentId)) throw new HttpError(404, 'Torneo no encontrado.');
}

/* ---------- Registration ---------- */

/** Letters (accents too) and digits, up to the longest code. */
const CODE_PATTERN = new RegExp(String.raw`^[\p{L}\p{N}]{1,${String(MAX_CODE_LENGTH)}}$`, 'u');

const capitalize = (text: string) => text.charAt(0).toLocaleUpperCase('es') + text.slice(1);

/** Longest name of a player or a delegation. */
const MAX_PLAYER_TEXT = 120;

function checkLengths(entry: Pick<NewPlayer, 'name' | 'delegation'>): void {
  if (entry.name.trim().length > MAX_PLAYER_TEXT) {
    throw new HttpError(
      400,
      `El nombre del jugador admite hasta ${String(MAX_PLAYER_TEXT)} caracteres.`,
    );
  }
  if (entry.delegation.trim().length > MAX_PLAYER_TEXT) {
    throw new HttpError(
      400,
      `La liga, delegación o club admite hasta ${String(MAX_PLAYER_TEXT)} caracteres.`,
    );
  }
}

/**
 * The delegation as the tournament already has it: a name written with other case, accents or
 * spaces is the same delegation, spelled as it was first registered, and with its code when
 * none is given.
 */
function joinDelegation(
  others: Player[],
  delegation: string,
  code: string | null,
): Pick<Player, 'delegation' | 'delegationCode'> {
  const key = nameKey(delegation);
  const same = key === '' ? [] : others.filter((other) => nameKey(other.delegation) === key);
  return {
    delegation: same.at(0)?.delegation ?? delegation,
    delegationCode:
      code ?? same.find((other) => other.delegationCode !== null)?.delegationCode ?? null,
  };
}

/**
 * A delegation has one name and one code: every player of it gets them. An empty code leaves
 * the others' as they are, unless `clearCode` (the code was removed on purpose): then the whole
 * delegation is left without one.
 */
function shareDelegation(
  players: Player[],
  { delegation, delegationCode }: Player,
  clearCode = false,
): void {
  const key = nameKey(delegation);
  if (key === '') return;
  for (const player of players) {
    if (nameKey(player.delegation) !== key) continue;
    player.delegation = delegation;
    if (delegationCode !== null || clearCode) player.delegationCode = delegationCode;
  }
}

function validateNewPlayer(entry: NewPlayer, players: Player[]): void {
  if (entry.name.trim() === '') throw new HttpError(400, 'Escribe el nombre del jugador.');
  checkLengths(entry);
  // Required by hand ("Independiente" if none); imported lists may still leave it empty.
  if (entry.delegation.trim() === '') {
    throw new HttpError(400, 'Escribe la liga, delegación o club del jugador.');
  }
  const code = delegationCodeOf(entry.delegationCode);
  if (code !== null && !CODE_PATTERN.test(code)) {
    throw new HttpError(
      400,
      `El código de liga es de hasta ${String(MAX_CODE_LENGTH)} letras o números (ej.: ANT).`,
    );
  }
  const conflict = delegationCodeConflict(players, entry.delegation, code);
  if (conflict) throw new HttpError(409, `${capitalize(conflict)}.`);
  if (entry.bib !== undefined) {
    if (!Number.isInteger(entry.bib) || entry.bib < 1) {
      throw new HttpError(400, 'El Nr. debe ser un número entero mayor que 0.');
    }
    const owner = players.find((player) => player.bib === entry.bib);
    if (owner) throw new HttpError(409, `El Nr. ${String(entry.bib)} ya es de ${owner.name}.`);
  }
  if (entry.ranking !== null && (!Number.isInteger(entry.ranking) || entry.ranking < 0)) {
    throw new HttpError(400, 'El ranking debe ser un número entero (0 o más).');
  }
  if (entry.category && entry.category.trim().length > 60) {
    throw new HttpError(400, 'La categoría admite hasta 60 caracteres.');
  }
  checkedDocument(entry.document, players);
}

/** A document written for a player (documentOf), free in the tournament; null: none. */
function checkedDocument(value: string | null | undefined, others: Player[]): string | null {
  let document: string | null;
  try {
    document = documentOf(value);
  } catch (error) {
    throw new HttpError(400, `${capitalize(error instanceof Error ? error.message : '')}.`);
  }
  const owner = document === null ? undefined : others.find((p) => p.document === document);
  if (owner) throw new HttpError(409, `El documento ${value ?? ''} ya es de ${owner.name}.`);
  return document;
}

/**
 * The tournament category a player goes to: the one given (it must be the tournament's), or
 * the only one when the tournament has a single category.
 */
function categoryFor(tournament: Tournament, given: string | null | undefined): string {
  const { categories } = tournament.settings;
  const name = given?.trim() ?? '';
  if (name === '') {
    const only = categories.at(0);
    if (categories.length === 1 && only !== undefined) return only;
    throw new HttpError(400, 'Elige la categoría del jugador.');
  }
  if (!categories.includes(name)) {
    throw new HttpError(400, `La categoría «${name}» no es de este torneo.`);
  }
  return name;
}

/**
 * Every category a player plays in Individual: the own one first, then the others chosen.
 * Each must be the tournament's and not younger than the own one (nobody plays down).
 * `exact` (chosen by hand): just the ones chosen, so the own one may be left out (they only
 * play up); none chosen is the own one alone.
 */
function chosenCategories(
  tournament: Tournament,
  name: string,
  own: string | null,
  chosen: string[],
  exact = false,
): string[] {
  const { categories } = tournament.settings;
  const age = categoryAge(tournament.settings.sport);
  const others = chosen.map((category) => category.trim()).filter((category) => category !== '');
  for (const category of others) {
    if (!categories.includes(category)) {
      throw new HttpError(400, `La categoría «${category}» no es de este torneo.`);
    }
    if (own !== null && age(category) < age(own)) {
      throw new HttpError(
        400,
        `${name.trim()} es de ${own}: no puede jugar ${category} (nadie juega en una categoría menor a la suya).`,
      );
    }
  }
  const first = own === null || (exact && others.length > 0) ? [] : [own];
  return [...new Set([...first, ...others])];
}

/**
 * Why a player has no competition in the tournament (their gender's division doesn't exist,
 * or no gender was given), or null when they have one. Libre is always mixed: whoever plays it
 * has a competition whatever their gender.
 */
function divisionProblem(
  settings: TournamentSettings,
  player: Pick<Player, 'category' | 'gender'> & { categories?: string[] },
): string | null {
  if (settings.divisions.includes('Mixto')) return null;
  if ([player.category, ...(player.categories ?? [])].some(isFreeCategory)) return null;
  if (player.gender === null) return 'falta el género (F o M)';
  const division = player.gender === 'F' ? 'Femenino' : 'Masculino';
  return settings.divisions.includes(division)
    ? null
    : `el torneo no tiene rama ${division.toLowerCase()}`;
}

/** Registers players: there is no limit of places ("cupos"). */
/**
 * Caps that keep one account from filling the database: tournaments per organizer and
 * participants per tournament (far above a big national open).
 */
export const MAX_TOURNAMENTS = 200;
export const MAX_PLAYERS = 3000;

/** `exact`: the categories were chosen by hand (see chosenCategories). */
function register(tournament: Tournament, entries: NewPlayer[], exact = false): Player[] {
  if (tournament.players.length + entries.length > MAX_PLAYERS) {
    throw new HttpError(
      400,
      `Un torneo admite hasta ${String(MAX_PLAYERS)} participantes: ya tiene ${String(tournament.players.length)}.`,
    );
  }
  const assigned: number[] = [];
  const added: Player[] = [];
  for (const entry of entries) {
    checkLengths(entry);
    const code = delegationCodeOf(entry.delegationCode);
    if (code !== null && !CODE_PATTERN.test(code)) {
      throw new HttpError(
        400,
        `${entry.name.trim()}: el código de liga es de hasta ${String(MAX_CODE_LENGTH)} letras o números.`,
      );
    }
    const bib = entry.bib ?? nextFreeBib(tournament.players, assigned);
    assigned.push(bib);
    const category = categoryFor(tournament, entry.category);
    // The own category first, then the older ones signed up for (only the tournament's).
    const categories = chosenCategories(
      tournament,
      entry.name,
      category,
      entry.categories ?? [],
      exact,
    );
    const document = checkedDocument(entry.document, [...tournament.players, ...added]);
    added.push({
      id: crypto.randomUUID(),
      bib,
      name: entry.name.trim(),
      ...joinDelegation([...tournament.players, ...added], entry.delegation.trim(), code),
      ranking: entry.ranking,
      gender: entry.gender ?? null,
      category,
      categories,
      modalities: entry.modalities ?? { ...INDIVIDUAL_ONLY },
      ...(document === null ? {} : { document }),
    });
  }
  // Individual needs the player's division; doubles check it when the pair is formed.
  for (const player of added) {
    const problem = player.modalities.individual
      ? divisionProblem(tournament.settings, player)
      : null;
    if (problem) throw new HttpError(400, `${player.name}: ${problem}.`);
  }
  // Players added after the draw stay "sin grupo" until placed by hand or redrawn.
  tournament.players = sortByRanking([...tournament.players, ...added]);
  for (const player of added) shareDelegation(tournament.players, player);
  return added;
}

export function addPlayer(
  tournamentId: string,
  entry: NewPlayer,
): { view: TournamentView; added: Player } {
  const tournament = load(tournamentId);
  validateNewPlayer(entry, tournament.players);
  const [added] = register(tournament, [entry], true);
  return { view: save(tournament), added };
}

function requirePlayer(tournament: Tournament, playerId: string): Player {
  const player = tournament.players.find((candidate) => candidate.id === playerId);
  if (!player) throw new HttpError(404, 'Jugador no encontrado.');
  return player;
}

/**
 * A group the player is in, in any of their competitions' draws ("Grupo 3 de U15 ·
 * Femenino"), or null.
 */
function groupOf(tournament: Tournament, player: Player): { group: string; key: string } | null {
  for (const competition of competitionsOfPlayer(tournament.settings, player)) {
    const { groups } = scopeOf(tournament, competition.key);
    const place = groups ? locatePlayer(groups, player) : null;
    const name = groups && place ? groups[place.groupIndex]?.name : undefined;
    if (name !== undefined) return { group: name, key: competition.key };
  }
  return null;
}

/**
 * Edits a registered player. Groups hold the same Player objects, so the change shows
 * everywhere; results don't depend on name, Nr. or ranking, so nothing else changes.
 * The category can only change while the player is in no group.
 */
export function updatePlayer(
  tournamentId: string,
  playerId: string,
  entry: NewPlayer & { bib: number },
): TournamentView {
  const tournament = load(tournamentId);
  const player = requirePlayer(tournament, playerId);
  validateNewPlayer(
    entry,
    tournament.players.filter((candidate) => candidate !== player),
  );
  const category =
    entry.category === undefined ? player.category : categoryFor(tournament, entry.category);
  const gender = entry.gender === undefined ? player.gender : entry.gender;
  // The categories chosen, when sent; otherwise the own category is swapped in the ones played
  // (the others signed up for stay, but not the ones now younger than the own: nobody plays down).
  const age = categoryAge(tournament.settings.sport);
  const categories =
    entry.categories === undefined
      ? withOwnCategory(player, category).filter(
          (name) => category === null || age(name) >= age(category),
        )
      : chosenCategories(tournament, entry.name, category, entry.categories, true);
  const problem = player.modalities.individual
    ? divisionProblem(tournament.settings, { category, categories, gender })
    : null;
  if (problem) throw new HttpError(400, `${player.name}: ${problem}.`);
  // Their pairs must still be valid with the new gender and category (and, once in the
  // bracket, stay in the same competition); a pair's category may change with them.
  const changed = { ...player, category, gender };
  const pairCategories = pairsOf(tournament, player).map((pair) => ({
    pair,
    category: checkedPair(
      tournament,
      pair.modality,
      pair.members.map((member) => (member === player ? changed : member)) as [Player, Player],
      pair,
    ),
  }));
  // So must their team (all men or all women; once in its groups, the same competition).
  const team = teamOf(tournament, player);
  const teamCategory = team
    ? checkedTeam(
        tournament,
        team.members.map((member) => (member === player ? changed : member)),
        team,
      )
    : null;
  // Categories and gender decide the competitions: they can only change while in no group.
  const keys = (candidate: Player) =>
    competitionsOfPlayer(tournament.settings, candidate)
      .map((competition) => competition.key)
      .join('|');
  const placed = groupOf(tournament, player);
  if (keys(player) !== keys({ ...player, category, categories, gender }) && placed !== null) {
    throw new HttpError(
      409,
      `${player.name} está en el Grupo ${placed.group} de ${placed.key}: sácalo del grupo antes de cambiarle la categoría o el género.`,
    );
  } // Gender only changes when sent; modalities stay as imported.
  const delegation = entry.delegation.trim();
  const sameDelegation = nameKey(delegation) === nameKey(player.delegation);
  // The code only changes when sent; moved to another delegation, it takes that one's.
  const code =
    entry.delegationCode === undefined
      ? sameDelegation
        ? player.delegationCode
        : null
      : delegationCodeOf(entry.delegationCode);
  // The same delegation written another way renames it (for all its players); another one
  // is joined as the tournament has it.
  const joined = sameDelegation
    ? { delegation, delegationCode: code }
    : joinDelegation(
        tournament.players.filter((candidate) => candidate !== player),
        delegation,
        code,
      );
  // The document only changes when sent (validateNewPlayer checked it is free).
  const document =
    entry.document === undefined ? (player.document ?? null) : documentOf(entry.document);
  Object.assign(player, {
    name: entry.name.trim(),
    ...joined,
    ranking: entry.ranking,
    bib: entry.bib,
    category,
    categories,
    gender,
    document,
  });
  for (const { pair, category: pairCategory } of pairCategories) pair.category = pairCategory;
  if (team && teamCategory !== null) team.category = teamCategory;
  // The code emptied on purpose (same delegation) is removed from all of it.
  shareDelegation(
    tournament.players,
    player,
    sameDelegation && entry.delegationCode !== undefined && code === null,
  );
  // A team's name is its delegation's.
  if (team) nameTeams(tournament);
  tournament.players = sortByRanking(tournament.players);
  return save(tournament);
}

/**
 * Removes a registered player who isn't in any group (before the draw, or "sin grupo").
 * A player in a group must be taken out first: their group's matches would change. Their
 * pairs are separated (the partner is left without a pair), unless a pair is already in the
 * bracket: then the player must be replaced in it first.
 */
export function removePlayer(tournamentId: string, playerId: string): TournamentView {
  const tournament = load(tournamentId);
  const player = requirePlayer(tournament, playerId);
  const group = groupOf(tournament, player);
  if (group !== null) {
    throw new HttpError(
      409,
      `${player.name} está en el Grupo ${group.group} de ${group.key}: sácalo del grupo (Grupos → Editar) o vuelve a sortear antes de eliminarlo.`,
    );
  }
  const pairs = pairsOf(tournament, player);
  for (const pair of pairs) {
    const drawn = drawnCompetitionOf(tournament, pair);
    if (drawn !== null) {
      throw new HttpError(
        409,
        `${player.name} juega ${pair.modality.toLowerCase()} con ${partnerOf(pair, player).name} y esa pareja ya está en la llave de ${drawn}: cámbialo por otro jugador en la pareja antes de eliminarlo.`,
      );
    }
  }
  // Their team loses them (it is dissolved if too few are left), unless it is in its groups.
  const team = teamOf(tournament, player);
  const drawnTeam = team ? drawnTeamCompetitionOf(tournament, team) : null;
  if (team && drawnTeam !== null) {
    throw new HttpError(
      409,
      `${player.name} juega en el equipo ${team.name} y ese equipo ya está en ${drawnTeam.where} de ${drawnTeam.key}: cámbialo por otro jugador en el equipo antes de eliminarlo.`,
    );
  }
  if (team) {
    team.members = team.members.filter((member) => member !== player);
    if (team.members.length < teamSize(tournament.settings.teamSystem).min) {
      tournament.teams = tournament.teams.filter((candidate) => candidate !== team);
    }
    nameTeams(tournament);
  }
  tournament.pairs = tournament.pairs.filter((pair) => !pairs.includes(pair));
  tournament.players = tournament.players.filter((candidate) => candidate !== player);
  return save(tournament);
}

/**
 * Removes every registered player. Not allowed once results are entered in any category;
 * before that, every draw and bracket is removed too, since they no longer have players.
 */
export function removeAllPlayers(tournamentId: string): TournamentView {
  const tournament = load(tournamentId);
  if (anyCategory(tournament, (scope) => hasResults(scope) || knockoutStarted(scope))) {
    throw new HttpError(
      409,
      'Ya hay resultados cargados: no se puede eliminar a todos los jugadores.',
    );
  }
  tournament.players = [];
  tournament.pairs = [];
  tournament.teams = [];
  tournament.stages = {};
  return save(tournament);
}

/** Where each category of the file goes: a tournament category, or null (not imported). */
export type CategoryMap = Partial<Record<string, string | null>>;

/** A category found in the file and where its players go. */
export interface FileCategory {
  /** As written in the file ("" when the cell is empty). */
  name: string;
  count: number;
  /** Tournament category its players go to; null = not imported (or not assigned yet). */
  target: string | null;
  /** False while it isn't assigned (the import can't go on). */
  assigned: boolean;
}

export interface ImportPreview {
  players: NewPlayer[];
  errors: string[];
  /**
   * Rows that play nothing of this tournament: no X in IND, and no DB/DX label of a modality
   * it plays.
   */
  skipped: number;
  /** Players of file categories marked "no importar". */
  skippedByCategory: number;
  /** Rows of players already registered (same name and category): not added again. */
  skippedExisting: number;
  /** Players already registered who get new categories (newly marked with an X). */
  updates: CategoryUpdate[];
  /** What the import does on its own, not blocking it (e.g. a Nr. already taken, changed). */
  notices: string[];
  fileCategories: FileCategory[];
  /** League codes of the file that aren't valid codes (too long, spaces…). */
  badCodes: BadCode[];
  /** The file's leagues (the ones alike next to each other), and which are one (`leagueMap`). */
  leagues: FileLeague[];
  /** Leagues of the registered players that aren't in the file: a file league can be one. */
  registeredLeagues: string[];
  /** Pairs of doubles and mixed doubles the labels (DB, DX) form. */
  pairs: PairPreview[];
  /**
   * Labels that don't form a pair (alone, three or more, genders that can't play together…):
   * they don't block the import, and those pairs can be made by hand.
   */
  pairNotices: string[];
  /** Teams the codes (column TEAM) form. */
  teams: TeamPreview[];
  /** Codes that don't form a team (too few or too many players, men and women together…). */
  teamNotices: string[];
}

/** A team the import forms. */
export interface TeamPreview {
  category: string;
  label: string;
  delegation: string;
  names: string[];
}

/** A pair the import forms. */
export interface PairPreview {
  modality: PairModality;
  category: string;
  label: string;
  names: [string, string];
}

/** The code the organizer writes for each invalid code of the file (missing = no code). */
export type CodeMap = Partial<Record<string, string>>;

/**
 * League of the file → the league it really is (another of the file, or a registered one):
 * "Carmen de viboral" → "El Carmen de Viboral". Names compare ignoring case and accents.
 */
export type LeagueMap = Partial<Record<string, string>>;

/** A league of the file. */
export interface FileLeague {
  /** As most of its players have it written ("Esparta", not "ESPARTA"). */
  name: string;
  /** Players of the file with it. */
  count: number;
  /** The league its players go to (`leagueMap`), or null: it stays as it is. */
  target: string | null;
  /** Other leagues (of the file or registered) whose name looks like this one's. */
  similar: string[];
}

/** A league code of the file that isn't a valid code. */
export interface BadCode {
  /** As in the file. */
  code: string;
  /** Players to import with it. */
  count: number;
  /** The valid code written for it (`codeMap`), or null: imported without code. */
  replacement: string | null;
}

/**
 * A registered player that an import signs up for more: categories, individual, or a doubles
 * or mixed doubles label they didn't have.
 */
export interface CategoryUpdate {
  playerId: string;
  name: string;
  /** Categories added (the tournament's, not had yet). */
  add: string[];
  /** Now plays individual too. */
  individual?: true;
  /** Doubles label given (they had none). */
  doubles?: string;
  /** Mixed doubles label given (they had none). */
  mixed?: string;
  /** Team code given (they had none). */
  team?: string;
}

/** The changes of an update on a player's modalities. */
function updatedModalities(player: Player, update: CategoryUpdate): PlayerModalities {
  return {
    ...player.modalities,
    ...(update.individual ? { individual: true } : {}),
    ...(update.doubles === undefined ? {} : { doubles: update.doubles }),
    ...(update.mixed === undefined ? {} : { mixed: update.mixed }),
    ...(update.team === undefined ? {} : { team: update.team }),
  };
}

/**
 * How a spreadsheet would be imported, without importing: the individual players read, the
 * file's categories and where each goes (`categoryMap`; a category with the same name as one
 * of the tournament goes there by itself), every problem (rows that can't be read, a number
 * already taken, a category not assigned…) and how many rows are skipped.
 */
export function previewImport(
  tournamentId: string,
  rows: string[][],
  categoryMap: CategoryMap = {},
  codeMap: CodeMap = {},
  leagueMap: LeagueMap = {},
): ImportPreview {
  const tournament = load(tournamentId);
  const { categories } = tournament.settings;
  const read = readPlayerRows(rows);
  const errors = [...read.errors];
  // The leagues the organizer said are one already have their final name.
  const leagues = leaguesOfFile(tournament.players, read.players, leagueMap);

  const counts = new Map<string, number>();
  for (const player of leagues.players) {
    const name = player.category ?? '';
    counts.set(name, (counts.get(name) ?? 0) + 1);
  }
  const fileCategories = [...counts].map(([name, count]): FileCategory => {
    if (Object.hasOwn(categoryMap, name)) {
      const target = categoryMap[name] ?? null;
      if (target !== null && !categories.includes(target)) {
        throw new HttpError(400, `La categoría «${target}» no es de este torneo.`);
      }
      return { name, count, target, assigned: true };
    }
    // Same name as a tournament category, or no category with a single-category tournament.
    const only = categories.at(0);
    if (categories.includes(name)) return { name, count, target: name, assigned: true };
    if (name === '' && categories.length === 1 && only !== undefined) {
      return { name, count, target: only, assigned: true };
    }
    return { name, count, target: null, assigned: false };
  });
  for (const category of fileCategories.filter((entry) => !entry.assigned)) {
    errors.push(
      `Elige a qué categoría del torneo van los de «${category.name || 'Sin categoría'}» (o «No importar»).`,
    );
  }

  const targetOf = (name: string) =>
    fileCategories.find((category) => category.name === name)?.target ?? null;
  const players: NewPlayer[] = [];
  const notices: string[] = [];
  let skippedByCategory = 0;
  let skippedExisting = 0;
  // Rows that play only modalities the tournament doesn't have.
  let skippedNothing = 0;
  // Players with a label of a pair modality the tournament doesn't play, by modality.
  const unplayedLabels = new Map<PairModality, number>();
  const plays = (modality: PairModality) => tournament.settings.modalities.includes(modality);
  const playsTeams = tournament.settings.modalities.includes(TEAM_MODALITY);
  // Players with a team code when the tournament doesn't play Equipos.
  let unplayedTeams = 0;
  // Categories marked in the file that the tournament doesn't have.
  const ignoredCategories = new Set<string>();
  // Players marked with an X in a category younger than their own: nobody plays down.
  const playingDown = new Set<string>();
  const age = categoryAge(tournament.settings.sport);
  // Codes in the file that aren't valid codes, by code.
  const badCodes = new Map<string, BadCode & { written: string | null }>();
  // Players already registered, by name and category: a list sent again doesn't duplicate them
  // (but the categories newly marked for them are added).
  const registered = new Map(
    tournament.players.map((player) => [
      `${personKey(player.name)}|${player.category ?? ''}`,
      player,
    ]),
  );
  const updates: CategoryUpdate[] = [];
  // Delegations and codes seen so far: the registered players, then the file's rows.
  const delegations = tournament.players.map(({ delegation, delegationCode }) => ({
    delegation,
    delegationCode,
  }));
  for (const player of leagues.players) {
    const target = targetOf(player.category ?? '');
    if (target === null) {
      skippedByCategory++;
      continue;
    }
    const modalities = player.modalities ?? { ...INDIVIDUAL_ONLY };
    for (const modality of PAIR_MODALITIES) {
      if (labelIn(modality, modalities) !== null && !plays(modality)) {
        unplayedLabels.set(modality, (unplayedLabels.get(modality) ?? 0) + 1);
      }
    }
    if (modalities.team !== null && !playsTeams) unplayedTeams++;
    // Only doubles (or teams) of a modality the tournament doesn't play: nothing to play here.
    const playsHere =
      modalities.individual ||
      (playsTeams && modalities.team !== null) ||
      PAIR_MODALITIES.some((modality) => plays(modality) && labelIn(modality, modalities) !== null);
    if (!playsHere) {
      skippedNothing++;
      continue;
    }
    // The categories marked with an X: the tournament's are kept, the others ignored; so are
    // the ones younger than the player's own (one plays in their own category or an older one).
    const marked = (player.categories ?? []).filter((name) => {
      if (!categories.includes(name)) {
        ignoredCategories.add(name);
        return false;
      }
      if (age(name) < age(target)) {
        playingDown.add(`${player.name}|${target}`);
        return false;
      }
      return true;
    });
    const existing = registered.get(`${personKey(player.name)}|${target}`);
    if (existing) {
      // Already registered: not added again, but what the file newly gives them is added
      // (categories marked, individual, a doubles or mixed label they didn't have).
      const has = categoriesOf(existing);
      const update: CategoryUpdate = {
        playerId: existing.id,
        name: existing.name,
        add: marked.filter((name) => !has.includes(name)),
        ...(modalities.individual && !existing.modalities.individual ? { individual: true } : {}),
        ...(modalities.doubles !== null && existing.modalities.doubles === null
          ? { doubles: modalities.doubles }
          : {}),
        ...(modalities.mixed !== null && existing.modalities.mixed === null
          ? { mixed: modalities.mixed }
          : {}),
        ...(playsTeams && modalities.team !== null && existing.modalities.team === null
          ? { team: modalities.team }
          : {}),
      };
      const changes =
        update.add.length > 0 ||
        update.individual !== undefined ||
        update.doubles !== undefined ||
        update.mixed !== undefined ||
        update.team !== undefined;
      if (changes) updates.push(update);
      else skippedExisting++;
      continue;
    }
    const code = codeFromFile(player.delegationCode ?? null, codeMap, badCodes);
    players.push({
      ...player,
      delegationCode: code,
      category: target,
      ...(player.categories === undefined ? {} : { categories: [...new Set([target, ...marked])] }),
    });
    const conflict = delegationCodeConflict(delegations, player.delegation, code);
    if (conflict) errors.push(`${player.name}: ${conflict}.`);
    else delegations.push({ delegation: player.delegation, delegationCode: code });
    // Individual needs the player's division (doubles tell it in pairNotices).
    const problem = modalities.individual
      ? divisionProblem(tournament.settings, {
          category: target,
          categories: marked,
          gender: player.gender ?? null,
        })
      : null;
    if (problem) errors.push(`${player.name}: ${problem}.`);
  }
  reportBadCodes([...badCodes.values()], errors, notices);
  for (const [modality, count] of unplayedLabels) {
    notices.unshift(
      `${String(count)} ${count === 1 ? 'jugador tiene' : 'jugadores tienen'} pareja de ${modality.toLowerCase()} (columna ${modality === 'Dobles' ? 'DB' : 'DX'}), pero el torneo no tiene esa modalidad: esas parejas no se forman.`,
    );
  }
  if (unplayedTeams > 0) {
    notices.unshift(
      `${String(unplayedTeams)} ${unplayedTeams === 1 ? 'jugador tiene' : 'jugadores tienen'} código de equipo (columna TEAM), pero el torneo no tiene la modalidad Equipos: esos equipos no se forman.`,
    );
  }
  // The pairs and teams the labels form: among the new players and the registered ones without
  // a pair (or team) yet (with the labels this file gives them).
  const sources = [
    ...tournament.players.map((registered) => {
      const update = updates.find((candidate) => candidate.playerId === registered.id);
      return update
        ? { ...registered, modalities: updatedModalities(registered, update) }
        : registered;
    }),
    ...players.map((entry) => ({
      name: entry.name,
      delegation: entry.delegation,
      gender: entry.gender ?? null,
      category: entry.category ?? null,
      modalities: entry.modalities ?? { ...INDIVIDUAL_ONLY },
    })),
  ];
  const formed = labelPairs(tournament, sources);
  const formedTeams = labelTeams(tournament, sources);
  if (playingDown.size > 0) {
    const count = playingDown.size;
    notices.unshift(
      `${String(count)} ${count === 1 ? 'jugador marcado' : 'jugadores marcados'} con X en una categoría menor a la suya: no se ${count === 1 ? 'inscribe' : 'inscriben'} ahí (se juega en la categoría propia o en una mayor).`,
    );
  }
  if (ignoredCategories.size > 0) {
    notices.unshift(
      `${[...ignoredCategories].join(', ')}: no ${ignoredCategories.size === 1 ? 'es categoría' : 'son categorías'} de este torneo; esas X no se tienen en cuenta.`,
    );
  }
  return {
    players: withBibs(tournament.players, players, notices),
    errors,
    skipped: read.skipped + skippedNothing,
    skippedByCategory,
    skippedExisting,
    updates,
    notices,
    fileCategories,
    badCodes: [...badCodes.values()].map(({ code, count, replacement }) => ({
      code,
      count,
      replacement,
    })),
    leagues: leagues.leagues,
    registeredLeagues: leagues.registered,
    pairs: formed.pairs.map(({ modality, category, label, members: [a, b] }) => ({
      modality,
      category,
      label,
      names: [a.name, b.name],
    })),
    pairNotices: formed.warnings,
    teams: formedTeams.teams.map(({ category, label, members }) => ({
      category,
      label,
      delegation: members.at(0)?.delegation ?? '',
      names: members.map(({ name }) => name),
    })),
    teamNotices: formedTeams.warnings,
  };
}

/**
 * The file's leagues, and its players with the league the organizer said each one really is
 * (`leagueMap`: "Carmen de viboral" → "El Carmen de Viboral", or a registered league). A league
 * that gets others keeps one code for all its players: the registered players', or the one its
 * own rows bring, or the one the others bring. Names compare ignoring case and accents.
 */
function leaguesOfFile(
  registeredPlayers: Player[],
  players: NewPlayer[],
  leagueMap: LeagueMap,
): { players: NewPlayer[]; leagues: FileLeague[]; registered: string[] } {
  // Each league of the file, written as most of its players have it.
  const writings = new Map<string, Map<string, number>>();
  for (const { delegation } of players) {
    const key = nameKey(delegation);
    if (key === '') continue;
    const forms = writings.get(key) ?? new Map<string, number>();
    forms.set(delegation.trim(), (forms.get(delegation.trim()) ?? 0) + 1);
    writings.set(key, forms);
  }
  const fileNames = new Map(
    [...writings].map(([key, forms]) => [
      key,
      [...forms].reduce((best, form) => (form[1] > best[1] ? form : best))[0],
    ]),
  );
  const counts = new Map(
    [...writings].map(([key, forms]) => [key, [...forms.values()].reduce((a, b) => a + b, 0)]),
  );
  const registeredNames = new Map<string, string>();
  for (const { delegation } of registeredPlayers) {
    const key = nameKey(delegation);
    if (key !== '' && !registeredNames.has(key)) registeredNames.set(key, delegation);
  }
  // A registered league keeps its name; the file's are as written.
  const display = (key: string) => registeredNames.get(key) ?? fileNames.get(key) ?? key;

  const links = new Map<string, string>();
  for (const [from, to] of Object.entries(leagueMap)) {
    if (to === undefined) continue;
    const source = nameKey(from);
    const target = nameKey(to);
    // A league no longer in the file (another file chosen): nothing to do.
    if (!fileNames.has(source) || source === target) continue;
    if (!fileNames.has(target) && !registeredNames.has(target)) {
      throw new HttpError(400, `«${to}» no es una liga del archivo ni del torneo.`);
    }
    links.set(source, target);
  }
  const finalOf = (key: string) => {
    const seen = new Set([key]);
    let at = key;
    for (let next = links.get(at); next !== undefined; next = links.get(at)) {
      if (seen.has(next)) {
        throw new HttpError(
          400,
          `«${display(key)}» y «${display(next)}» quedan unidas la una en la otra: deja una de las dos como está.`,
        );
      }
      seen.add(next);
      at = next;
    }
    return at;
  };

  // One code per league that gets others.
  const merged = new Set([...links.keys()].map(finalOf));
  const codes = new Map<string, string>();
  const offer = (key: string, code: string | null | undefined) => {
    if (merged.has(key) && code && !codes.has(key)) codes.set(key, code);
  };
  for (const player of registeredPlayers) offer(nameKey(player.delegation), player.delegationCode);
  for (const player of players) {
    const key = nameKey(player.delegation);
    if (!links.has(key)) offer(key, player.delegationCode);
  }
  for (const player of players) {
    const key = nameKey(player.delegation);
    if (links.has(key)) offer(finalOf(key), player.delegationCode);
  }

  const result = players.map((player) => {
    const key = nameKey(player.delegation);
    const final = key === '' ? key : finalOf(key);
    if (!merged.has(final)) return player;
    return { ...player, delegation: display(final), delegationCode: codes.get(final) ?? null };
  });

  const registered = [...registeredNames]
    .filter(([key]) => !fileNames.has(key))
    .map(([, name]) => name);
  const allNames = [...fileNames.values(), ...registered];
  const leagues = [...fileNames]
    .map(([key, name]): FileLeague => {
      const final = finalOf(key);
      return {
        name,
        count: counts.get(key) ?? 0,
        target: final === key ? null : display(final),
        similar: allNames.filter((other) => other !== name && leaguesLookAlike(name, other)),
      };
    })
    .sort((a, b) => leagueSortKey(a.name).localeCompare(leagueSortKey(b.name)));
  return {
    players: result,
    leagues,
    registered: registered.toSorted((a, b) => a.localeCompare(b, 'es')),
  };
}

/**
 * The code a player of the file gets: the file's when it is a valid code; otherwise the one
 * the organizer wrote for it (`codeMap`), or none. Each invalid one is counted in `badCodes`.
 */
function codeFromFile(
  code: string | null,
  codeMap: CodeMap,
  badCodes: Map<string, BadCode & { written: string | null }>,
): string | null {
  if (code === null || CODE_PATTERN.test(code)) return code;
  let entry = badCodes.get(code);
  if (!entry) {
    const written = delegationCodeOf(codeMap[code]);
    const valid = written !== null && CODE_PATTERN.test(written);
    entry = { code, count: 0, replacement: valid ? written : null, written };
    badCodes.set(code, entry);
  }
  entry.count++;
  return entry.replacement;
}

/** A code written that isn't valid blocks the import; one left empty is only a notice. */
function reportBadCodes(
  badCodes: (BadCode & { written: string | null })[],
  errors: string[],
  notices: string[],
): void {
  const rule = `el código de liga es de hasta ${String(MAX_CODE_LENGTH)} letras o números`;
  for (const { code, written, replacement } of badCodes) {
    if (written !== null && replacement === null) {
      errors.push(`«${written}» (en lugar de «${code}»): ${rule}.`);
    }
  }
  const empty = badCodes.filter((entry) => entry.written === null).map((entry) => entry.code);
  if (empty.length > 0) {
    const listed = empty.map((code) => '«' + code + '»').join(', ');
    const plural = empty.length === 1 ? '' : 'n';
    notices.unshift(
      `${listed}: ${rule}; escribe uno en su lugar o se importa${plural} sin código (la liga conserva su nombre).`,
    );
  }
}

/**
 * How old a category of the sport is, by its place in the catalog (U11 = 0 … Mayores): a
 * category outside it counts as the oldest, so it never blocks anyone. Libre counts as
 * Mayores (both are the adults'; anyone younger may play up into either).
 */
function categoryAge(sport: string): (category: string) => number {
  const sportId = catalog.findSport(sport)?.id;
  const names = sportId === undefined ? [] : catalog.categoriesOfSport(sportId).map((c) => c.name);
  return (category) => {
    const index = names.indexOf(isFreeCategory(category) ? 'Mayores' : category);
    return index === -1 ? names.length : index;
  };
}

/** A person's name to compare: lowercase, without accents nor extra spaces. */
function personKey(name: string): string {
  return name.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/**
 * The Nr. of each imported player, so they never clash with the registered ones: the file's
 * Nr. when it's free; otherwise (or with none) the next ones after the highest in use, in the
 * file's order. Each Nr. changed is told in `notices`.
 */
function withBibs(registered: Player[], players: NewPlayer[], notices: string[]): NewPlayer[] {
  const owners = new Map(registered.map((player) => [player.bib, player.name]));
  // The file's free numbers are kept: the new ones go after them too.
  const kept = players
    .map((player) => player.bib)
    .filter((bib): bib is number => bib !== undefined && !owners.has(bib));
  let next = Math.max(0, ...owners.keys(), ...kept);
  return players.map((player) => {
    if (player.bib !== undefined && !owners.has(player.bib)) return player;
    next++;
    const owner = player.bib === undefined ? undefined : owners.get(player.bib);
    if (owner !== undefined && player.bib !== undefined) {
      notices.push(
        `${player.name}: el Nr. ${String(player.bib)} ya es de ${owner}; se le asigna el Nr. ${String(next)}.`,
      );
    }
    return { ...player, bib: next };
  });
}

export function importPlayers(
  tournamentId: string,
  rows: string[][],
  categoryMap: CategoryMap = {},
  codeMap: CodeMap = {},
  leagueMap: LeagueMap = {},
): { view: TournamentView; added: Player[] } {
  const tournament = load(tournamentId);
  const { players, errors, updates } = previewImport(
    tournamentId,
    rows,
    categoryMap,
    codeMap,
    leagueMap,
  );
  if (errors.length > 0) {
    throw new HttpError(400, 'Hay problemas por resolver antes de importar.', errors);
  }
  if (players.length === 0 && updates.length === 0) {
    throw new HttpError(400, 'No hay jugadores nuevos ni categorías nuevas para importar.');
  }
  // Players already registered: the categories newly marked are added (they wait "sin grupo"
  // in a competition already drawn, as anyone registered after the draw).
  for (const update of updates) {
    const player = requirePlayer(tournament, update.playerId);
    player.categories = [...new Set([...categoriesOf(player), ...update.add])];
    player.modalities = updatedModalities(player, update);
  }
  const added = players.length > 0 ? register(tournament, players) : [];
  // The pairs and teams the labels form, as the preview showed them.
  addLabelPairs(tournament);
  addLabelTeams(tournament);
  return { view: save(tournament), added };
}

/* ---------- Registration sheets (one file per league) ---------- */

/** A player of a file's sheet "Jugadores": `ref` is their number in that file only. */
export interface SheetPlayer {
  ref: number;
  /** Their row in the sheet (for the messages). */
  row: number;
  document: string | null;
  name: string;
  league: string;
  code: string | null;
  gender: string | null;
  ranking: number | null;
  category: string | null;
}

/** A row of a modality sheet: a competition (its key) and the file's numbers it takes. */
export interface SheetEntry {
  competition: string;
  /** One number (Individual), two (a pair) or the players of a team. */
  refs: number[];
  /** Where it is in the file ("Dobles, DOBLES · U15 · MASCULINO, fila 9"), for the messages. */
  where: string;
}

/** A league's registration file, as the frontend reads it. */
export interface SheetFile {
  name: string;
  players: SheetPlayer[];
  entries: SheetEntry[];
}

/** What importing registration files does (or would do, in the preview). */
export interface SheetImport {
  /** New players. */
  added: number;
  /** Players already registered (same document, or same name and category) who get more. */
  updated: number;
  /** New sign-ups to Individual competitions, and new pairs and teams. */
  individual: number;
  pairs: number;
  teams: number;
  /** Rows registered already as they are (e.g. the same file again): left as they are. */
  existing: number;
  /** What blocks the import: one per problem, saying where it is. */
  errors: string[];
  /** What doesn't block it (players of "Jugadores" in no modality: not imported). */
  notices: string[];
}

/** "U-11", "SUB 11", "u11" → "U11": a category as written, to compare. */
const categoryKey = (name: string) =>
  name.toUpperCase().replaceAll(/[\s-]/g, '').replace(/^SUB/, 'U');

const sameMembers = (a: Player[], b: Player[]) =>
  a.length === b.length && a.every((member) => b.includes(member));

/**
 * Imports the files on `tournament` (not saved): their players, found by document (else by
 * name and own category) among the registered ones or created with the next Nr., and what each
 * plays. Every problem is collected, not thrown.
 */
function applySheets(tournament: Tournament, files: SheetFile[]): SheetImport {
  const result: SheetImport = {
    added: 0,
    updated: 0,
    individual: 0,
    pairs: 0,
    teams: 0,
    existing: 0,
    errors: [],
    notices: [],
  };
  const { settings } = tournament;
  const competitions = new Map(competitionsOf(settings).map((entry) => [entry.key, entry]));
  const sportId = catalog.findSport(settings.sport)?.id;
  const ownCategories = new Map(
    (sportId === undefined ? [] : catalog.categoriesOfSport(sportId)).map(({ name }) => [
      categoryKey(name),
      name,
    ]),
  );
  const created = new Set<Player>();
  const changed = new Set<Player>();

  for (const file of files) {
    const prefix = files.length > 1 ? `${file.name}: ` : '';
    const fail = (message: string) => result.errors.push(`${prefix}${message}`);
    const rows = new Map<number, SheetPlayer>();
    for (const row of file.players) {
      if (rows.has(row.ref))
        fail(`Jugadores, fila ${String(row.row)}: el Nº ${String(row.ref)} está repetido.`);
      else rows.set(row.ref, row);
    }
    // Each number once: the player it is (null: it has a problem, already told).
    const resolved = new Map<number, Player | null>();
    const playerOf = (ref: number, where: string): Player | null => {
      const row = rows.get(ref);
      if (!row) {
        fail(`${where}: el Nº ${String(ref)} no está en la hoja Jugadores.`);
        return null;
      }
      if (!resolved.has(ref)) {
        const problems: string[] = [];
        const player = sheetPlayer(tournament, row, ownCategories, problems, created, changed);
        for (const problem of problems) fail(`Jugadores, fila ${String(row.row)}: ${problem}.`);
        resolved.set(ref, player);
      }
      return resolved.get(ref) ?? null;
    };

    const used = new Set<number>();
    for (const entry of file.entries) {
      const competition = competitions.get(entry.competition);
      if (!competition) {
        fail(`${entry.where}: el torneo no tiene la competencia «${entry.competition}».`);
        continue;
      }
      for (const ref of entry.refs) used.add(ref);
      const members = entry.refs.map((ref) => playerOf(ref, entry.where));
      if (!members.every((member) => member !== null)) continue;
      try {
        const added = signUp(tournament, competition, members);
        if (added) {
          result[added] += 1;
          for (const member of members) changed.add(member);
        } else {
          result.existing += 1;
        }
      } catch (error) {
        if (!(error instanceof HttpError)) throw error;
        fail(`${entry.where}: ${error.message}`);
      }
    }
    const unused = file.players.filter((row) => !used.has(row.ref));
    if (unused.length > 0) {
      const names = unused.slice(0, 5).map((row) => `Nº ${String(row.ref)} ${row.name}`);
      result.notices.push(
        `${prefix}${unused.length === 1 ? 'Un jugador' : `${String(unused.length)} jugadores`} de la hoja Jugadores no ${unused.length === 1 ? 'está' : 'están'} en ninguna modalidad y no se ${unused.length === 1 ? 'importa' : 'importan'}: ${names.join(', ')}${unused.length > 5 ? '…' : ''}.`,
      );
    }
  }
  if (tournament.players.length > MAX_PLAYERS) {
    result.errors.push(
      `Un torneo admite hasta ${String(MAX_PLAYERS)} participantes: con estos archivos tendría ${String(tournament.players.length)}.`,
    );
  }
  result.added = created.size;
  result.updated = [...changed].filter((player) => !created.has(player)).length;
  tournament.players = sortByRanking(tournament.players);
  nameTeams(tournament);
  return result;
}

/**
 * The player a row of "Jugadores" is: the registered one with its document (else with its
 * name and own category, if neither has another document), or a new one (added to the
 * tournament, with the next Nr.). Null when the row has problems (`problems`).
 */
function sheetPlayer(
  tournament: Tournament,
  row: SheetPlayer,
  ownCategories: Map<string, string>,
  problems: string[],
  created: Set<Player>,
  changed: Set<Player>,
): Player | null {
  const name = row.name.trim();
  const delegation = row.league.trim();
  if (name === '') problems.push(`falta el nombre del Nº ${String(row.ref)}`);
  if (name.length > MAX_PLAYER_TEXT || delegation.length > MAX_PLAYER_TEXT) {
    problems.push(`el nombre y la liga admiten hasta ${String(MAX_PLAYER_TEXT)} caracteres`);
  }
  let document: string | null = null;
  try {
    document = documentOf(row.document);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : 'documento no válido');
  }
  const genderText = (row.gender ?? '').trim().toUpperCase();
  const gender: Gender | null =
    genderText === ''
      ? null
      : genderText.startsWith('F')
        ? 'F'
        : genderText.startsWith('M')
          ? 'M'
          : null;
  if (genderText !== '' && gender === null)
    problems.push(`el género es F o M (dice «${row.gender ?? ''}»)`);
  if (row.ranking !== null && (!Number.isInteger(row.ranking) || row.ranking < 0)) {
    problems.push('el ranking es un número entero (0 o más)');
  }
  const categoryText = (row.category ?? '').trim();
  const category =
    categoryText === '' ? null : (ownCategories.get(categoryKey(categoryText)) ?? null);
  if (categoryText !== '' && category === null) {
    problems.push(
      `la categoría «${categoryText}» no existe (${[...ownCategories.values()].join(', ')})`,
    );
  }
  const code = delegationCodeOf(row.code);
  if (code !== null && !CODE_PATTERN.test(code)) {
    problems.push(
      `el código de liga «${code}» es de hasta ${String(MAX_CODE_LENGTH)} letras o números`,
    );
  }
  if (problems.length > 0) return null;

  const key = personKey(name);
  const registered =
    (document === null ? undefined : tournament.players.find((p) => p.document === document)) ??
    tournament.players.find(
      (p) =>
        personKey(p.name) === key &&
        p.category === category &&
        (document === null || (p.document ?? null) === null),
    );
  if (registered) {
    if (document !== null && (registered.document ?? null) === null) {
      registered.document = document;
      changed.add(registered);
    }
    return registered;
  }
  const player: Player = {
    id: crypto.randomUUID(),
    bib: nextFreeBib(tournament.players),
    name,
    ...joinDelegation(tournament.players, delegation, code),
    ranking: row.ranking,
    gender,
    category,
    categories: [],
    modalities: { individual: false, doubles: null, mixed: null, team: null },
    ...(document === null ? {} : { document }),
  };
  tournament.players.push(player);
  shareDelegation(tournament.players, player);
  created.add(player);
  return player;
}

/**
 * Signs players up for a competition: one player (Individual), a pair or a team, checked as by
 * hand. Returns what was added, or null when it was registered already. Throws HttpError.
 */
function signUp(
  tournament: Tournament,
  competition: Competition,
  members: Player[],
): 'individual' | 'pairs' | 'teams' | null {
  const { category, modality } = competition;
  if (modality === INDIVIDUAL) {
    const player = members.at(0);
    if (!player || members.length !== 1) throw new HttpError(400, 'Va un jugador por fila.');
    return signUpIndividual(tournament, competition, player) ? 'individual' : null;
  }
  if (modality === TEAM_MODALITY) {
    if (
      tournament.teams.some(
        (team) => team.category === category && sameMembers(team.members, members),
      )
    ) {
      return null;
    }
    const team: Team = {
      id: crypto.randomUUID(),
      modality: TEAM_MODALITY,
      category: checkedTeam(tournament, members, undefined, category),
      label: null,
      name: '',
      members,
    };
    if (competitionOfTeam(tournament.settings, team)?.key !== competition.key) {
      throw new HttpError(
        400,
        `Ese equipo no juega ${competition.key} (revisa el género de sus jugadores).`,
      );
    }
    tournament.teams.push(team);
    return 'teams';
  }
  const a = members.at(0);
  const b = members.at(1);
  if (!a || !b || members.length !== 2) {
    throw new HttpError(400, 'Falta el otro jugador de la pareja (cada pareja son dos filas).');
  }
  if (
    tournament.pairs.some(
      (pair) =>
        pair.modality === modality &&
        pair.category === category &&
        sameMembers(pair.members, members),
    )
  ) {
    return null;
  }
  const pair: Pair = {
    id: crypto.randomUUID(),
    modality,
    category: checkedPair(tournament, modality, [a, b], undefined, category),
    label: null,
    members: [a, b],
  };
  if (competitionOfPair(tournament.settings, pair)?.key !== competition.key) {
    throw new HttpError(
      400,
      `${a.name} y ${b.name} no juegan ${competition.key} (revisa su género).`,
    );
  }
  tournament.pairs.push(pair);
  return 'pairs';
}

/** A player in an Individual competition (its division, never younger than their own). */
function signUpIndividual(
  tournament: Tournament,
  competition: Competition,
  player: Player,
): boolean {
  const age = categoryAge(tournament.settings.sport);
  if (competition.division !== 'Mixto') {
    const gender = competition.division === 'Femenino' ? 'F' : 'M';
    if (player.gender === null)
      throw new HttpError(400, `Falta el género (F o M) de ${player.name}.`);
    if (player.gender !== gender) {
      throw new HttpError(400, `${player.name} no juega ${competition.key} (revisa su género).`);
    }
  }
  if (player.category !== null && age(competition.category) < age(player.category)) {
    throw new HttpError(
      400,
      `${player.name} es ${player.category}: no puede jugar ${competition.category} (nadie juega en una categoría menor que la suya).`,
    );
  }
  const playing = player.modalities.individual ? categoriesOf(player) : [];
  if (playing.includes(competition.category)) return false;
  player.categories = [...playing, competition.category];
  player.modalities = { ...player.modalities, individual: true };
  return true;
}

/**
 * Registration files of the leagues (several at once): their players and what each plays. The
 * preview (`dryRun`) tells what it would do; importing needs no problem left and something new.
 */
export function importSheets(
  tournamentId: string,
  files: SheetFile[],
  dryRun: boolean,
): SheetImport & { view?: TournamentView } {
  const tournament = load(tournamentId);
  const result = applySheets(tournament, files);
  if (dryRun) return result;
  if (result.errors.length > 0) {
    throw new HttpError(400, 'Hay problemas por resolver antes de importar.', result.errors);
  }
  if (result.added + result.updated + result.individual + result.pairs + result.teams === 0) {
    throw new HttpError(400, 'No hay nada nuevo para importar: todo ya está inscrito.');
  }
  return { ...result, view: save(tournament) };
}

/* ---------- Pairs (doubles, mixed doubles) ---------- */

/** What forming pairs needs of a player (one being imported has no id yet). */
type PairSource = Pick<Player, 'name' | 'delegation' | 'gender' | 'category' | 'modalities'> & {
  id?: string;
};

/** A player's label for a pair modality: DB for doubles, DX for mixed doubles. */
function labelIn(modality: PairModality, modalities: PlayerModalities): string | null {
  return modality === 'Dobles' ? modalities.doubles : modalities.mixed;
}

/**
 * The division a pair plays in: Dobles mixtos, always "Mixto"; Dobles, the players' gender's
 * (or "Mixto", if that's the tournament's). Null when the tournament doesn't have it.
 */
function pairDivision(
  settings: TournamentSettings,
  modality: PairModality,
  gender: Gender | null,
): Division | null {
  if (modality === 'Dobles mixtos' || settings.divisions.includes('Mixto')) return 'Mixto';
  if (gender === null) return null;
  const division = gender === 'F' ? 'Femenino' : 'Masculino';
  return settings.divisions.includes(division) ? division : null;
}

/**
 * The pairs that the labels (DB, DX) form, in each pair modality the tournament plays, among
 * the players not in a pair of it yet (domain/pairs.ts); and why other labels form none.
 */
function labelPairs<P extends PairSource>(
  tournament: Tournament,
  players: P[],
): { pairs: (LabeledPair<P> & { modality: PairModality })[]; warnings: string[] } {
  const { settings } = tournament;
  const pairs: (LabeledPair<P> & { modality: PairModality })[] = [];
  const warnings: string[] = [];
  for (const modality of PAIR_MODALITIES) {
    if (!settings.modalities.includes(modality)) continue;
    const paired = new Set(
      tournament.pairs
        .filter((pair) => pair.modality === modality)
        .flatMap((pair) => pair.members.map((member) => member.id)),
    );
    const labeled = players.flatMap((player) => {
      const label = labelIn(modality, player.modalities);
      const category = groupedCategoryOf(player.category);
      if (label === null || category === null) return [];
      if (player.id !== undefined && paired.has(player.id)) return [];
      const { name, delegation, gender } = player;
      return [{ item: player, name, delegation, gender, category, label }];
    });
    const formed = pairsFromLabels(modality, labeled);
    warnings.push(...formed.warnings);
    for (const pair of formed.pairs) {
      const [first] = pair.members;
      if (pairDivision(settings, modality, first.gender) === null) {
        warnings.push(
          `${pair.label} de ${first.delegation} (${pair.category}): el torneo no tiene la rama ${first.gender === 'F' ? 'femenina' : 'masculina'}; no se forma la pareja.`,
        );
        continue;
      }
      pairs.push({ ...pair, modality });
    }
  }
  return { pairs, warnings };
}

/** Adds the pairs the registered players' labels form. Returns how many and the warnings. */
function addLabelPairs(tournament: Tournament): { formed: number; warnings: string[] } {
  const { pairs, warnings } = labelPairs(tournament, tournament.players);
  for (const { modality, category, label, members } of pairs) {
    tournament.pairs.push({ id: crypto.randomUUID(), modality, category, label, members });
  }
  return { formed: pairs.length, warnings };
}

/** The pairs a player is in (one per modality and category, at most). */
function pairsOf(tournament: Tournament, player: Player): Pair[] {
  return tournament.pairs.filter((pair) => pair.members.includes(player));
}

function partnerOf(pair: Pair, player: Player): Player {
  return pair.members[0] === player ? pair.members[1] : pair.members[0];
}

/** The competition whose bracket already has the pair (it was drawn), or null. */
function drawnCompetitionOf(tournament: Tournament, pair: Pair): string | null {
  const competition = competitionOfPair(tournament.settings, pair);
  return competition && tournament.stages[competition.key]?.knockout ? competition.key : null;
}

/**
 * A player's own category for a pair or a team: Libre is played only in Individual, so whoever
 * has it as their own pairs up in Mayores.
 */
function groupedCategoryOf<C extends string | null>(category: C): C | 'Mayores' {
  return isFreeCategory(category) ? 'Mayores' : category;
}

/**
 * The category players play in together (a pair, a team): the oldest of their own ones (a
 * younger player may play up, never down). `what`: "la pareja" or "el equipo".
 */
function olderCategory(tournament: Tournament, players: Player[], what: string): string {
  const age = categoryAge(tournament.settings.sport);
  let oldest: string | null = null;
  for (const player of players) {
    if (player.category === null) {
      throw new HttpError(
        400,
        `${player.name} no tiene categoría: elígela antes de formar ${what}.`,
      );
    }
    const own = groupedCategoryOf(player.category);
    if (oldest === null || age(own) > age(oldest)) oldest = own;
  }
  if (oldest === null) throw new HttpError(400, `Elige los jugadores de ${what}.`);
  return oldest;
}

/**
 * The category a pair (or a team) plays: the one chosen by hand (`wanted`), else the one it
 * already has (`current`), else the oldest of its players' own ones. Any of the tournament's
 * categories, but never younger than the oldest player's own one (nobody plays down).
 */
function pairCategoryFor(
  tournament: Tournament,
  members: Player[],
  wanted: string | undefined,
  current: string | undefined,
  what = 'la pareja',
): string {
  const age = categoryAge(tournament.settings.sport);
  const lowest = olderCategory(tournament, members, what);
  if (wanted === undefined) {
    return current !== undefined && age(current) >= age(lowest) ? current : lowest;
  }
  const category = wanted.trim();
  if (!tournament.settings.categories.includes(category)) {
    throw new HttpError(400, `La categoría «${category}» no es de este torneo.`);
  }
  if (isFreeCategory(category)) {
    throw new HttpError(
      400,
      `Libre se juega solo en individual: ${what} no puede jugar Libre (elige Mayores u otra categoría).`,
    );
  }
  if (age(category) < age(lowest)) {
    const older = members.find((member) => member.category === lowest);
    throw new HttpError(
      400,
      `${older?.name ?? 'Un jugador'} es ${lowest}: ${what} no puede jugar ${category} (nadie juega en una categoría menor que la suya).`,
    );
  }
  return category;
}

/**
 * Checks two players as a pair of the modality and returns the category it plays (see
 * pairCategoryFor). They must be two, able to play together (genders), in no other pair of
 * the modality, and the pair must have a competition in the tournament. `pair`: the pair being
 * changed; once it is in the bracket, it must stay in the same competition.
 */
function checkedPair(
  tournament: Tournament,
  modality: PairModality,
  members: [Player, Player],
  pair?: Pair,
  wanted?: string,
): string {
  const [a, b] = members;
  if (a.id === b.id) throw new HttpError(400, 'Elige dos jugadores distintos para la pareja.');
  const problem = pairGenderProblem(modality, a, b);
  if (problem) throw new HttpError(400, `${capitalize(problem)}.`);
  const category = pairCategoryFor(tournament, members, wanted, pair?.category);
  // One pair per modality and category: the same player (or the same pair) can play another
  // category, formed there on its own (in the file or by hand).
  for (const member of members) {
    const other = tournament.pairs.find(
      (candidate) =>
        candidate !== pair &&
        candidate.modality === modality &&
        candidate.category === category &&
        candidate.members.some((player) => player.id === member.id),
    );
    if (other) {
      const partner = other.members.find((player) => player.id !== member.id);
      throw new HttpError(
        409,
        `${member.name} ya juega ${modality.toLowerCase()} ${category} con ${partner?.name ?? 'otro jugador'}: sepáralos primero.`,
      );
    }
  }
  const division = pairDivision(tournament.settings, modality, a.gender);
  if (division === null) {
    throw new HttpError(
      400,
      `El torneo no tiene la rama ${a.gender === 'F' ? 'femenina' : 'masculina'}: esa pareja no tendría dónde jugar.`,
    );
  }
  const drawn = pair ? drawnCompetitionOf(tournament, pair) : null;
  const key = competitionKey(modality, category, division);
  if (drawn !== null && drawn !== key) {
    throw new HttpError(
      409,
      `La pareja ya está en la llave de ${drawn}: con ese cambio jugaría ${key}.`,
    );
  }
  return category;
}

function requirePair(tournament: Tournament, pairId: string): Pair {
  const pair = tournament.pairs.find((candidate) => candidate.id === pairId);
  if (!pair) throw new HttpError(404, 'Pareja no encontrada.');
  return pair;
}

function requireMembers(tournament: Tournament, playerIds: string[]): [Player, Player] {
  const a = playerIds.at(0);
  const b = playerIds.at(1);
  if (playerIds.length !== 2 || a === undefined || b === undefined) {
    throw new HttpError(400, 'Una pareja son dos jugadores.');
  }
  return [requirePlayer(tournament, a), requirePlayer(tournament, b)];
}

/**
 * Forms a pair by hand (two delegations, two categories): it plays the category chosen, or the
 * older of its players' own ones. A pair formed after its bracket was drawn waits outside it
 * until it takes a bye or the bracket is drawn again.
 */
export function addPair(
  tournamentId: string,
  modality: string,
  playerIds: string[],
  category?: string,
): { view: TournamentView; added: Pair } {
  const tournament = load(tournamentId);
  const played = PAIR_MODALITIES.find((name) => name === modality);
  if (!played || !tournament.settings.modalities.includes(played)) {
    throw new HttpError(400, `El torneo no tiene la modalidad «${modality}».`);
  }
  const members = requireMembers(tournament, playerIds);
  const added: Pair = {
    id: crypto.randomUUID(),
    modality: played,
    category: checkedPair(tournament, played, members, undefined, category),
    label: null,
    members,
  };
  tournament.pairs.push(added);
  return { view: save(tournament), added };
}

/**
 * Changes the players of a pair, or its category (kept when not sent, unless a new player is
 * older). Once it is in the bracket only a player can change (a replacement: the pair keeps
 * its place, and the change is kept in the audit trail), and it must stay in the same
 * competition.
 */
export function updatePair(
  tournamentId: string,
  pairId: string,
  playerIds: string[],
  category?: string,
): TournamentView {
  const tournament = load(tournamentId);
  const pair = requirePair(tournament, pairId);
  const members = requireMembers(tournament, playerIds);
  pair.category = checkedPair(tournament, pair.modality, members, pair, category);
  pair.members = members;
  return save(tournament);
}

/** Separates a pair (its players stay registered, without a pair). Not once in the bracket. */
export function removePair(tournamentId: string, pairId: string): TournamentView {
  const tournament = load(tournamentId);
  const pair = requirePair(tournament, pairId);
  const drawn = drawnCompetitionOf(tournament, pair);
  if (drawn !== null) {
    throw new HttpError(
      409,
      `La pareja ${participantName(pair)} ya está en la llave de ${drawn}: para separarla, primero borra el sorteo de la llave (o cambia a uno de sus jugadores).`,
    );
  }
  tournament.pairs = tournament.pairs.filter((candidate) => candidate !== pair);
  return save(tournament);
}

/**
 * Forms the pairs the registered players' labels (DB, DX) give, among those without a pair
 * (e.g. after adding Dobles to a tournament whose list was already imported).
 */
export function formLabelPairs(tournamentId: string): {
  view: TournamentView;
  formed: number;
  warnings: string[];
} {
  const tournament = load(tournamentId);
  const { formed, warnings } = addLabelPairs(tournament);
  return { view: save(tournament), formed, warnings };
}

/* ---------- Teams (Equipos) ---------- */

function requireTeamModality(tournament: Tournament): void {
  if (!tournament.settings.modalities.includes(TEAM_MODALITY)) {
    throw new HttpError(400, 'El torneo no tiene la modalidad «Equipos».');
  }
}

/**
 * The teams the codes (column TEAM) form, among the players in no team yet (domain/teams.ts),
 * and why other codes form none. Nothing when the tournament doesn't play Equipos.
 */
function labelTeams<P extends PairSource>(
  tournament: Tournament,
  players: P[],
): { teams: LabeledTeam<P>[]; warnings: string[] } {
  const { settings } = tournament;
  if (!settings.modalities.includes(TEAM_MODALITY)) return { teams: [], warnings: [] };
  const inTeam = new Set(tournament.teams.flatMap((team) => team.members.map(({ id }) => id)));
  const labeled = players.flatMap((player) => {
    const label = player.modalities.team;
    const category = groupedCategoryOf(player.category);
    if (label === null || category === null) return [];
    if (player.id !== undefined && inTeam.has(player.id)) return [];
    const { name, delegation, gender } = player;
    return [{ item: player, name, delegation, gender, category, label }];
  });
  const formed = teamsFromLabels(settings.teamSystem, labeled);
  const teams: LabeledTeam<P>[] = [];
  const warnings = [...formed.warnings];
  for (const team of formed.teams) {
    const gender = team.members.at(0)?.gender ?? null;
    const division = gender === 'F' ? 'Femenino' : 'Masculino';
    if (!teamDivisions(settings.divisions).includes(division)) {
      warnings.push(
        `Equipo ${team.label} de ${team.members.at(0)?.delegation ?? ''} (${team.category}): el torneo no tiene la rama ${division.toLowerCase()}; no se forma el equipo.`,
      );
      continue;
    }
    teams.push(team);
  }
  return { teams, warnings };
}

/** Adds the teams the registered players' codes form. Returns how many and the warnings. */
function addLabelTeams(tournament: Tournament): { formed: number; warnings: string[] } {
  const { teams, warnings } = labelTeams(tournament, tournament.players);
  for (const { category, label, members } of teams) {
    tournament.teams.push({
      id: crypto.randomUUID(),
      modality: TEAM_MODALITY,
      category,
      label,
      name: '',
      members,
    });
  }
  nameTeams(tournament);
  return { formed: teams.length, warnings };
}

/** The team a player is in (one at most), or undefined. */
function teamOf(tournament: Tournament, player: Player): Team | undefined {
  return tournament.teams.find((team) => team.members.includes(player));
}

/**
 * Where the team was already drawn: the competition and "los grupos" (or "la final", when 1
 * or 2 teams play it directly); null if it wasn't.
 */
function drawnTeamCompetitionOf(
  tournament: Tournament,
  team: Team,
): { key: string; where: string } | null {
  const competition = competitionOfTeam(tournament.settings, team);
  const stage = competition ? tournament.stages[competition.key] : undefined;
  if (!competition || !stage) return null;
  if (stage.groups && locatePlayer<Participant>(stage.groups, team)) {
    return { key: competition.key, where: 'los grupos' };
  }
  const inBracket = stage.knockout?.slots.some(
    (slot) => slot.kind === 'entry' && slot.id === team.id,
  );
  return inBracket ? { key: competition.key, where: 'la final' } : null;
}

/**
 * Checks players as a team and returns the category it plays (see pairCategoryFor): as many as
 * the system allows, all men or all women, in no other team, and with a competition in the
 * tournament. `team`: the team being changed; once in its groups, it must stay in the same
 * competition.
 */
function checkedTeam(
  tournament: Tournament,
  members: Player[],
  team?: Team,
  wanted?: string,
): string {
  if (new Set(members.map(({ id }) => id)).size !== members.length) {
    throw new HttpError(400, 'Un jugador está repetido en el equipo.');
  }
  const { settings } = tournament;
  const problem = teamProblem(settings.teamSystem, members);
  if (problem) throw new HttpError(400, `${capitalize(problem)}.`);
  for (const member of members) {
    const other = teamOf(tournament, member);
    if (other && other !== team) {
      throw new HttpError(
        409,
        `${member.name} ya juega en el equipo ${other.name}: sácalo de ese equipo primero.`,
      );
    }
  }
  const category = pairCategoryFor(tournament, members, wanted, team?.category, 'el equipo');
  const competition = competitionOfTeam(settings, {
    id: team?.id ?? '',
    modality: TEAM_MODALITY,
    category,
    label: null,
    name: '',
    members,
  });
  if (!competition) {
    const division = members.at(0)?.gender === 'F' ? 'femenina' : 'masculina';
    throw new HttpError(
      400,
      `El torneo no tiene la rama ${division}: ese equipo no tendría dónde jugar.`,
    );
  }
  const drawn = team ? drawnTeamCompetitionOf(tournament, team) : null;
  if (drawn !== null && drawn.key !== competition.key) {
    throw new HttpError(
      409,
      `El equipo ya está en ${drawn.where} de ${drawn.key}: con ese cambio jugaría ${competition.key}.`,
    );
  }
  return category;
}

function requireTeam(tournament: Tournament, teamId: string): Team {
  const team = tournament.teams.find((candidate) => candidate.id === teamId);
  if (!team) throw new HttpError(404, 'Equipo no encontrado.');
  return team;
}

/** A team is formed by hand: players of any delegation, in the category chosen or the oldest. */
export function addTeam(
  tournamentId: string,
  playerIds: string[],
  category?: string,
): { view: TournamentView; added: Team } {
  const tournament = load(tournamentId);
  requireTeamModality(tournament);
  const members = playerIds.map((id) => requirePlayer(tournament, id));
  const added: Team = {
    id: crypto.randomUUID(),
    modality: TEAM_MODALITY,
    category: checkedTeam(tournament, members, undefined, category),
    label: null,
    name: '',
    members,
  };
  tournament.teams.push(added);
  nameTeams(tournament);
  return { view: save(tournament), added };
}

/**
 * Changes the players of a team, or its category (kept when not sent, unless a new player is
 * older). Once in its groups it must stay in the same competition (a replacement keeps its
 * place, and is kept in the audit trail).
 */
export function updateTeam(
  tournamentId: string,
  teamId: string,
  playerIds: string[],
  category?: string,
): TournamentView {
  const tournament = load(tournamentId);
  const team = requireTeam(tournament, teamId);
  const members = playerIds.map((id) => requirePlayer(tournament, id));
  team.category = checkedTeam(tournament, members, team, category);
  team.members = members;
  nameTeams(tournament);
  return save(tournament);
}

/** Dissolves a team (its players stay registered). Not once it is in its groups. */
export function removeTeam(tournamentId: string, teamId: string): TournamentView {
  const tournament = load(tournamentId);
  const team = requireTeam(tournament, teamId);
  const drawn = drawnTeamCompetitionOf(tournament, team);
  if (drawn !== null) {
    throw new HttpError(
      409,
      drawn.where === 'la final'
        ? `El equipo ${team.name} ya está en la final de ${drawn.key}: borra el sorteo de la llave antes de disolverlo.`
        : `El equipo ${team.name} ya está en los grupos de ${drawn.key}: sácalo del grupo (o vuelve a sortear) antes de disolverlo.`,
    );
  }
  tournament.teams = tournament.teams.filter((candidate) => candidate !== team);
  nameTeams(tournament);
  return save(tournament);
}

/**
 * Forms the teams the registered players' codes (column TEAM) give, among those in no team
 * (e.g. after adding Equipos to a tournament whose list was already imported).
 */
export function formLabelTeams(tournamentId: string): {
  view: TournamentView;
  formed: number;
  warnings: string[];
} {
  const tournament = load(tournamentId);
  requireTeamModality(tournament);
  const { formed, warnings } = addLabelTeams(tournament);
  return { view: save(tournament), formed, warnings };
}

/* ---------- Group stage ---------- */

function validateGroupSize(groupSize: number): void {
  if (!Number.isInteger(groupSize) || groupSize < MIN_GROUP_SIZE || groupSize > MAX_GROUP_SIZE) {
    throw new HttpError(
      400,
      `Los grupos deben ser de ${String(MIN_GROUP_SIZE)} a ${String(MAX_GROUP_SIZE)} jugadores.`,
    );
  }
}

export function previewGroupDraw(
  tournamentId: string,
  category: string,
  groupSize: number,
): DrawPreview {
  const { scope: tournament } = loadScope(tournamentId, category);
  const { settings } = tournament;
  const players = groupEntrants(tournament);
  // «Todos contra todos»: one group with everyone, whatever size was asked for.
  const size = playsRoundRobin(tournament) ? Math.max(players.length, MIN_GROUP_SIZE) : groupSize;
  if (!playsRoundRobin(tournament)) validateGroupSize(groupSize);
  return drawPreview(players, size, settings.seeded, teamRankedOf(settings));
}

export function drawTournamentGroups(
  tournamentId: string,
  category: string,
  groupSize: number,
): TournamentView {
  const { tournament: owner, scope: tournament, competition } = loadScope(tournamentId, category);
  if (isDirectKnockout(competition)) {
    throw new HttpError(409, 'En dobles no hay grupos: las parejas van directo a la llave.');
  }
  const roundRobin = playsRoundRobin(tournament);
  if (!roundRobin) validateGroupSize(groupSize);
  requireGroupStageOpen(tournament);
  // Individual players, or teams in Equipos.
  const players: Participant[] = groupEntrants(tournament);
  if (players.length < MIN_GROUP_SIZE) {
    throw new HttpError(
      409,
      competition.modality === TEAM_MODALITY
        ? `Con ${String(players.length)} ${players.length === 1 ? 'equipo' : 'equipos'} no hay grupos: se juega la final directamente (en Llaves). Los grupos necesitan al menos ${String(MIN_GROUP_SIZE)} equipos.`
        : `Se necesitan al menos ${String(MIN_GROUP_SIZE)} jugadores en individual.`,
    );
  }
  if (roundRobin && players.length > ROUND_ROBIN_MAX_PLAYERS) {
    throw new HttpError(
      409,
      `En «Todos contra todos» juegan hasta ${String(ROUND_ROBIN_MAX_PLAYERS)} jugadores y en esta categoría hay ${String(players.length)}: quita inscritos o usa otro formato.`,
    );
  }
  if (hasResults(tournament)) {
    throw new HttpError(409, 'Ya hay resultados cargados: no se puede volver a sortear.');
  }
  tournament.groups = drawGroups(
    players,
    roundRobin ? 1 : groupCountFor(players.length, groupSize),
    Math.random,
    tournament.settings.seeded,
    teamRankedOf(tournament.settings),
  );
  tournament.results = {};
  tournament.knockout = null; // a new group draw invalidates the bracket draw
  tournament.knockoutResults = {};
  // New groups, new matches: the old schedule and cards no longer apply.
  tournament.schedule = {};
  tournament.cards = {};
  return saveScope(owner, tournament);
}

/**
 * Deletes the group draw (every round, in «Grupos sucesivos») while no group match has a
 * result: the competition goes back to before the draw, as if never drawn. The bracket drawn
 * from those groups goes with it, and so do the matches' schedule and cards. The program's
 * cells stay (a new draw fills them again), as when drawing again.
 */
export function deleteGroupDraw(tournamentId: string, category: string): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  if (!scope.groups) throw new HttpError(409, 'Los grupos no están sorteados.');
  requireGroupStageOpen(scope);
  if (hasResults(scope)) {
    throw new HttpError(409, 'Ya hay resultados cargados: el sorteo de grupos no se puede borrar.');
  }
  scope.groups = null;
  scope.results = {};
  scope.knockout = null;
  scope.knockoutResults = {};
  scope.schedule = {};
  scope.cards = {};
  return saveScope(owner, scope);
}

/**
 * The players (Equipos: teams) of a group set by hand: 3-6 (3-20 in «Todos contra todos»),
 * none repeated, all playing it.
 */
function groupParticipants(tournament: CategoryScope, playerIds: string[]): Participant[] {
  const max = playsRoundRobin(tournament) ? ROUND_ROBIN_MAX_PLAYERS : MAX_GROUP_SIZE;
  if (playerIds.length < MIN_GROUP_SIZE || playerIds.length > max) {
    throw new HttpError(
      400,
      `Un grupo necesita entre ${String(MIN_GROUP_SIZE)} y ${String(max)} jugadores.`,
    );
  }
  if (new Set(playerIds).size !== playerIds.length) {
    throw new HttpError(400, 'Un jugador está repetido en el grupo.');
  }
  return playerIds.map((id): Participant => {
    if (tournament.modality === TEAM_MODALITY) {
      const team = tournament.teams.find((candidate) => candidate.id === id);
      if (!team) throw new HttpError(400, 'Hay un equipo que no juega esta competencia.');
      return team;
    }
    const player = tournament.players.find((candidate) => candidate.id === id);
    if (!player) throw new HttpError(400, 'Hay un jugador que no está inscrito en esta categoría.');
    if (!player.modalities.individual) {
      throw new HttpError(400, `${player.name} no juega individual: no puede estar en un grupo.`);
    }
    return player;
  });
}

/**
 * A group added by hand at the end, with players taken from other groups (which lose those
 * matches' results) or without one. Not once the bracket is drawn (it counts the groups) nor,
 * in «Grupos sucesivos», after the 1st round. Never in «Todos contra todos» (one group only).
 */
export function addGroupByHand(
  tournamentId: string,
  category: string,
  playerIds: string[],
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const groups = requireGroups(tournament);
  requireGroupStageOpen(tournament);
  if (playsRoundRobin(tournament)) {
    throw new HttpError(
      409,
      'En «Todos contra todos» hay un solo grupo con todos: agrega al jugador editando ese grupo.',
    );
  }
  if (tournament.knockout) {
    throw new HttpError(
      409,
      'Las llaves ya están sorteadas: un grupo más cambia los clasificados. Vuelve a sortear los grupos para armarlos de nuevo.',
    );
  }
  if (playsGroupRounds(tournament) && splitRounds(groups, {}).length > 1) {
    throw new HttpError(
      409,
      'Solo se agregan grupos en la 1.ª ronda: las siguientes se arman con los que pasan.',
    );
  }
  const added = addGroup(groups, groupParticipants(tournament, playerIds));
  if ('tooSmall' in added) {
    const { name, size } = added.tooSmall;
    throw new HttpError(
      400,
      `El Grupo ${name} quedaría con ${String(size)}: un grupo necesita al menos ${String(MIN_GROUP_SIZE)}.`,
    );
  }
  tournament.groups = added.groups;
  // Matches of every group that lost players changed: their results no longer apply.
  tournament.results = Object.fromEntries(
    Object.entries(tournament.results).filter(
      ([key]) => !added.touched.some((index) => key.startsWith(`${String(index)}-`)),
    ),
  );
  return saveScope(owner, tournament);
}

export function setGroupPlayers(
  tournamentId: string,
  category: string,
  groupIndex: number,
  playerIds: string[],
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const groups = requireGroups(tournament);
  requireGroupStageOpen(tournament);
  if (!Number.isInteger(groupIndex) || groupIndex < 0 || groupIndex >= groups.length) {
    throw new HttpError(404, 'Grupo no encontrado.');
  }
  requireLastRound(tournament, groupIndex);
  const players = groupParticipants(tournament, playerIds);

  const { groups: next, touched } = playsGroupRounds(tournament)
    ? replaceRoundPlayers(groups, groupIndex, players)
    : replaceGroupPlayers(groups, groupIndex, players);
  tournament.groups = next;
  // Matches of every group touched changed: their results no longer apply.
  tournament.results = Object.fromEntries(
    Object.entries(tournament.results).filter(
      ([key]) => !touched.some((index) => key.startsWith(`${String(index)}-`)),
    ),
  );
  return saveScope(owner, tournament);
}

/**
 * replaceGroupPlayers within the round of the group (a round's players stay in it). After the
 * 1st round, its players are the ones who went on: they can only trade groups.
 */
function replaceRoundPlayers(
  groups: Group<Participant>[],
  groupIndex: number,
  players: Participant[],
): { groups: Group<Participant>[]; touched: number[] } {
  const round = storedRoundAt(splitRounds(groups, {}), groupIndex);
  if (!round) throw new HttpError(404, 'Grupo no encontrado.');
  const { first } = round;
  const replaced = replaceGroupPlayers(round.groups, groupIndex - first, players);
  if (round.number > 1) {
    const ids = (list: Group<Participant>[]) =>
      list
        .flatMap((group) => group.players.map(({ id }) => id))
        .sort()
        .join();
    if (ids(replaced.groups) !== ids(round.groups)) {
      throw new HttpError(
        400,
        `En la ${groupRoundName(round.number - 1)} juegan los clasificados de la anterior: solo pueden cambiar de grupo entre ellos.`,
      );
    }
  }
  return {
    groups: [
      ...groups.slice(0, first),
      ...replaced.groups,
      ...groups.slice(first + round.groups.length),
    ],
    touched: replaced.touched.map((index) => first + index),
  };
}

/**
 * Order of a tie no criterion could break, as the organizer drew it (best first): it decides
 * the positions (and who qualifies) among those players. `playerIds` must be exactly the
 * players of such a tie in a finished group; an empty list removes the drawn order.
 */
export function setTieOrder(
  tournamentId: string,
  category: string,
  groupIndex: number,
  playerIds: string[],
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const groups = requireGroups(tournament);
  requireGroupStageOpen(tournament);
  const group = Number.isInteger(groupIndex) ? groups[groupIndex] : undefined;
  if (!group) throw new HttpError(404, 'Grupo no encontrado.');
  requireLastRound(tournament, groupIndex);
  const { results, settings } = tournament;

  if (playerIds.length === 0) {
    delete group.tieOrder;
    return saveScope(owner, tournament);
  }
  if (countFinished(group, groupIndex, results, settings.groupRules) < matchCount(group)) {
    throw new HttpError(409, 'Termina los partidos del grupo antes de definir el desempate.');
  }
  // The ties as they are without any drawn order: the players must form one nothing breaks.
  const { rows } = computeGroupTable(
    { ...group, tieOrder: [] },
    groupIndex,
    results,
    settings.groupRules,
  );
  const tied = rows.filter((row) => playerIds.includes(row.player.id));
  const tiePoints = tied.at(0)?.points;
  const sameTie =
    new Set(playerIds).size === playerIds.length &&
    tied.length === playerIds.length &&
    tied.every((row) => row.tieUnresolved && row.points === tiePoints) &&
    rows.filter((row) => row.tieUnresolved && row.points === tiePoints).length === tied.length;
  if (playerIds.length < 2 || !sameTie) {
    throw new HttpError(
      400,
      'Esos jugadores no forman un empate sin resolver: el orden por sorteo solo se define para un empate que ningún criterio desempata.',
    );
  }
  // Other drawn ties of the group stay as they were.
  group.tieOrder = [
    ...(group.tieOrder ?? []).filter((id) => !playerIds.includes(id)),
    ...playerIds,
  ];
  return saveScope(owner, tournament);
}

function requireMatch(tournament: CategoryScope, groupIndex: number, matchIndex: number): string {
  const groups = requireGroups(tournament);
  requireGroupStageOpen(tournament);
  const group = Number.isInteger(groupIndex) ? groups[groupIndex] : undefined;
  if (!group) throw new HttpError(404, 'Grupo no encontrado.');
  requireLastRound(tournament, groupIndex);
  if (
    !Number.isInteger(matchIndex) ||
    matchIndex < 0 ||
    matchIndex >= pairingsFor(group.players.length).length
  ) {
    throw new HttpError(404, 'Partido no encontrado.');
  }
  return matchKey(groupIndex, matchIndex);
}

export function updateSet(
  tournamentId: string,
  category: string,
  groupIndex: number,
  matchIndex: number,
  setIndex: number,
  side: 0 | 1,
  value: number | null,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  requireSingleMatch(tournament);
  const key = requireMatch(tournament, groupIndex, matchIndex);
  tournament.results = withSet(
    tournament.results,
    key,
    tournament.settings.groupRules,
    setIndex,
    side,
    value,
  );
  return saveScope(owner, tournament);
}

/** Final score of a group match in sets ("3-1"), when the tournament is scored by sets. */
export function updateScore(
  tournamentId: string,
  category: string,
  groupIndex: number,
  matchIndex: number,
  side: 0 | 1,
  value: number | null,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  requireSingleMatch(tournament);
  const key = requireMatch(tournament, groupIndex, matchIndex);
  tournament.results = withScore(
    tournament.results,
    key,
    tournament.settings.groupRules,
    side,
    value,
  );
  return saveScope(owner, tournament);
}

/** Results with one set score changed (shared by group and knockout matches). */
function withSet(
  results: Results,
  key: string,
  rules: GroupRules,
  setIndex: number,
  side: 0 | 1,
  value: number | null,
): Results {
  const { setsPerMatch } = rules;
  if (rules.scoring === 'sets') {
    throw new HttpError(409, 'Este torneo se carga solo con el marcador final en sets (3-1).');
  }
  if (!Number.isInteger(setIndex) || setIndex < 0 || setIndex >= setsPerMatch) {
    throw new HttpError(404, 'Set no encontrado.');
  }
  if (value !== null && (!Number.isInteger(value) || value < 0 || value > 999)) {
    throw new HttpError(400, 'Los puntos de un set van de 0 a 999.');
  }
  const current: MatchResult = results[key] ?? {
    sets: emptySets({ ...DEFAULT_RULES, setsPerMatch }),
  };
  if (current.walkover !== undefined) {
    throw new HttpError(409, 'El partido está marcado como W.O.: deshazlo para cargar sets.');
  }
  return {
    ...results,
    [key]: {
      ...current,
      sets: current.sets.map((set, index) => {
        if (index !== setIndex) return set;
        return side === 0 ? [value, set[1]] : [set[0], value];
      }),
    },
  };
}

/** Results with one side of the final score in sets changed (scoring "sets"). */
function withScore(
  results: Results,
  key: string,
  rules: GroupRules,
  side: 0 | 1,
  value: number | null,
): Results {
  if (rules.scoring !== 'sets') {
    throw new HttpError(409, 'Este torneo se carga con los puntos de cada set.');
  }
  const toWin = setsToWin(rules);
  if (value !== null && (!Number.isInteger(value) || value < 0 || value > toWin)) {
    throw new HttpError(
      400,
      `Al mejor de ${String(rules.setsPerMatch)}, los sets ganados van de 0 a ${String(toWin)}.`,
    );
  }
  const current: MatchResult = results[key] ?? { sets: emptySets(rules) };
  if (current.walkover !== undefined) {
    throw new HttpError(
      409,
      'El partido está marcado como W.O.: deshazlo para cargar el marcador.',
    );
  }
  const score = current.score ?? [null, null];
  return {
    ...results,
    [key]: { ...current, score: side === 0 ? [value, score[1]] : [score[0], value] },
  };
}

/** Results with a walkover set (absent side) or undone (null): either way the sets start empty. */
function withWalkover(
  results: Results,
  key: string,
  setsPerMatch: number,
  absent: 0 | 1 | null,
): Results {
  const sets = emptySets({ ...DEFAULT_RULES, setsPerMatch });
  return { ...results, [key]: absent === null ? { sets } : { sets, walkover: absent } };
}

/**
 * An encounter between teams with a team that didn't show up (it loses 3-0), or undone (null):
 * either way its matches start empty; the lineup handed in stays.
 */
function withEncounterWalkover(results: Results, key: string, absent: 0 | 1 | null): Results {
  const lineup = results[key]?.lineup;
  const result: MatchResult = {
    sets: [],
    games: [],
    ...(lineup ? { lineup } : {}),
    ...(absent === null ? {} : { walkover: absent }),
  };
  return { ...results, [key]: result };
}

/** Team encounters are entered match by match (see the encounter routes), not as one match. */
function requireSingleMatch(scope: CategoryScope): void {
  if (scope.modality === TEAM_MODALITY) {
    throw new HttpError(
      409,
      'En equipos se cargan los partidos de cada encuentro (alineación, dobles y cada partido).',
    );
  }
}

/** Marks who didn't show up (the other wins by W.O.); null undoes it. */
export function setWalkover(
  tournamentId: string,
  category: string,
  groupIndex: number,
  matchIndex: number,
  absent: 0 | 1 | null,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const key = requireMatch(tournament, groupIndex, matchIndex);
  // A walkover replaces any sets entered; undoing it starts from an empty scoresheet.
  tournament.results =
    tournament.modality === TEAM_MODALITY
      ? withEncounterWalkover(tournament.results, key, absent)
      : withWalkover(tournament.results, key, tournament.settings.groupRules.setsPerMatch, absent);
  return saveScope(owner, tournament);
}

/* ---------- Successive group rounds («Grupos sucesivos») ---------- */

/** The rounds of a competition that plays them (409 for any other). */
function requireGroupRounds(scope: CategoryScope): StoredRound[] {
  if (!playsGroupRounds(scope)) {
    throw new HttpError(409, 'Solo el individual de «Grupos sucesivos» juega rondas de grupos.');
  }
  return splitRounds(requireGroups(scope), scope.results);
}

/** Group index of a group match's result ("2-1") or schedule/cards key ("g:2-1", "g:2-1/0"). */
function groupIndexOfKey(key: string): number | null {
  const match = /^(?:g:)?(\d+)-/.exec(key);
  return match ? Number(match[1]) : null;
}

/** Entries of a record whose group (by key) is before `first`: the later groups' go. */
function beforeGroup<T>(record: Partial<Record<string, T>>, first: number) {
  return Object.fromEntries(
    Object.entries(record).filter(([key]) => {
      const index = groupIndexOfKey(key);
      return index === null || index < first;
    }),
  );
}

/**
 * Draws the next round once every group of the last one has its 1st and 2nd decided: with 4
 * or fewer of them, the final group; otherwise new groups of the tournament's group size. Its
 * groups go on numbering after the earlier rounds'.
 */
export function drawNextGroupRound(tournamentId: string, category: string): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  const rounds = requireGroupRounds(scope);
  const groups = scope.groups ?? [];
  const last = rounds.at(-1);
  if (!last) throw new HttpError(409, 'Primero sortea los grupos.');
  if (isFinalRound(last)) {
    throw new HttpError(409, 'El grupo final ya está sorteado: no hay más rondas.');
  }
  const qualifiers = roundQualifiers(last, scope.settings.groupRules);
  if (!qualifiers) {
    throw new HttpError(
      409,
      `La ${groupRoundName(last.number - 1)} aún no termina: la siguiente ronda se sortea cuando cada grupo tiene su 1.º y su 2.º (todos los partidos jugados y los empates resueltos).`,
    );
  }
  const groupCount = nextRoundGroupCount(qualifiers.length, scope.settings.defaultGroupSize);
  const drawn = drawNextRound(qualifiers, groupCount, Math.random).map(
    (group, index): Group<Participant> => ({
      ...group,
      name: String(groups.length + index + 1),
      round: last.number + 1,
    }),
  );
  scope.groups = [...groups, ...drawn];
  return saveScope(owner, scope);
}

/**
 * Deletes the last round drawn (not the 1st: that is drawn again with the group draw) while
 * it has no results, with its schedule and cards.
 */
export function deleteLastGroupRound(tournamentId: string, category: string): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  const rounds = requireGroupRounds(scope);
  const last = rounds.at(-1);
  if (!last || last.number === 1) {
    throw new HttpError(
      409,
      'Solo está la 1.ª ronda: para cambiarla, vuelve a sortear los grupos.',
    );
  }
  if (anyResults(last.results)) {
    throw new HttpError(
      409,
      `La ${groupRoundName(last.number - 1)} ya tiene resultados: no se puede borrar.`,
    );
  }
  scope.groups = (scope.groups ?? []).slice(0, last.first);
  scope.results = beforeGroup(scope.results, last.first);
  scope.schedule = beforeGroup(scope.schedule, last.first);
  scope.cards = beforeGroup(scope.cards, last.first);
  return saveScope(owner, scope);
}

/* ---------- Knockout ---------- */

function requireKnockoutNotStarted(tournament: CategoryScope): void {
  if (knockoutStarted(tournament)) {
    throw new HttpError(
      409,
      'Las llaves ya tienen resultados: no se puede volver a sortear ni mover posiciones.',
    );
  }
}

/**
 * The bracket is drawn once every group is over and its qualifiers are decided: only then is
 * it known who is 1.º and 2.º (and of which delegation), so they can be kept apart.
 */
function requireGroupsFinished(tournament: CategoryScope, groups: Group<Participant>[]): void {
  const { results, settings } = tournament;
  const playerOf = slotPlayerOf(tournament);
  groups.forEach((group, groupIndex) => {
    const finished = countFinished(group, groupIndex, results, settings.groupRules);
    const total = matchCount(group);
    if (finished < total) {
      throw new HttpError(
        409,
        `El Grupo ${group.name} aún no termina (${String(finished)} de ${String(total)} partidos): las llaves se sortean cuando terminan todos los grupos.`,
      );
    }
    for (let place = 1; place <= settings.qualifiersPerGroup; place++) {
      if (!playerOf({ kind: 'qualifier', place: place === 1 ? 1 : 2, groupIndex })) {
        throw new HttpError(
          409,
          `El Grupo ${group.name} tiene un empate sin resolver en los clasificados: resuélvelo antes de sortear las llaves.`,
        );
      }
    }
  });
}

/** A new (or no) bracket: its results, schedule and cards go (the group matches keep theirs). */
function resetKnockout(scope: CategoryScope, knockout: KnockoutDraw | null): void {
  scope.knockout = knockout;
  scope.knockoutResults = {};
  scope.schedule = Object.fromEntries(
    Object.entries(scope.schedule).filter(([key]) => !key.startsWith('k:')),
  );
  scope.cards = Object.fromEntries(
    Object.entries(scope.cards).filter(([key]) => !key.startsWith('k:')),
  );
}

export function drawTournamentKnockout(tournamentId: string, category: string): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  if (playsDirect(tournament)) {
    // Doubles: the pairs go straight into the bracket (seeded by the sum of their rankings).
    // Equipos with 1 or 2 teams: the final directly.
    requireKnockoutNotStarted(tournament);
    const entrants = directEntrants(tournament);
    const teams = tournament.modality === TEAM_MODALITY;
    if (entrants.length < 2) {
      throw new HttpError(
        409,
        teams
          ? 'Se necesitan 2 equipos para la final (con uno solo, ese es el campeón).'
          : 'Se necesitan al menos 2 parejas para sortear la llave.',
      );
    }
    if (teams && entrants.length > DIRECT_TEAMS) {
      throw new HttpError(
        409,
        `Ya hay ${String(entrants.length)} equipos: borra la final y sortea los grupos.`,
      );
    }
    resetKnockout(
      tournament,
      drawDirectKnockout(entrants, Math.random, tournament.settings.seeded),
    );
    return saveScope(owner, tournament);
  }
  if (playsGroupRounds(tournament)) {
    throw new HttpError(
      409,
      'En «Grupos sucesivos» el individual no tiene llaves: se juegan rondas de grupos hasta el grupo final.',
    );
  }
  if (playsRoundRobin(tournament)) {
    throw new HttpError(
      409,
      'En «Todos contra todos» el individual no tiene llaves: la tabla del grupo es el resultado final.',
    );
  }
  const groups = requireGroups(tournament);
  if (groups.length === 1) {
    throw new HttpError(
      409,
      'Es un grupo único: no hay llaves, la tabla del grupo es el resultado final.',
    );
  }
  requireKnockoutNotStarted(tournament);
  requireGroupsFinished(tournament, groups);
  // Qualifiers are kept apart from their delegation: group winners as far apart as their
  // seed positions allow, runners-up out of first-round matches with it.
  resetKnockout(
    tournament,
    drawKnockout(
      groups.length,
      Math.random,
      slotPlayerOf(tournament),
      tournament.settings.qualifiersPerGroup,
    ),
  );
  return saveScope(owner, tournament);
}

/**
 * Deletes the bracket's draw while it has no results (e.g. to separate a pair in it, or to
 * draw it again later). The groups stay as they are.
 */
export function deleteKnockoutDraw(tournamentId: string, category: string): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  if (!tournament.knockout) throw new HttpError(409, 'La llave no está sorteada.');
  requireKnockoutNotStarted(tournament);
  resetKnockout(tournament, null);
  return saveScope(owner, tournament);
}

/**
 * Hand edit of a bracket without groups: a pair (or a bye) goes to a position, swapping with
 * whoever is there. A pair not in the bracket yet (formed after the draw) can take a bye's
 * place. Seeds 1 and 2 (top and bottom) stay, when the draw is seeded.
 */
function moveDirectSlot(
  scope: CategoryScope,
  knockout: KnockoutDraw,
  position: number,
  slot: BracketSlot,
): KnockoutDraw {
  const teams = scope.modality === TEAM_MODALITY;
  if (slot.kind === 'qualifier') {
    throw new HttpError(
      400,
      `Esta llave no tiene grupos: mueve ${teams ? 'equipos' : 'parejas'} o byes.`,
    );
  }
  if (scope.settings.seeded && isFixedSeedPosition(knockout.size, position)) {
    throw new HttpError(409, 'Las siembras 1 y 2 (arriba y abajo del cuadro) no se pueden mover.');
  }
  if (slot.kind === 'bye') {
    if (!knockout.slots.some((candidate) => candidate.kind === 'bye')) {
      throw new HttpError(400, 'Este cuadro no tiene byes.');
    }
    return moveSlot(knockout, position, slot);
  }
  if (!directEntrants(scope).some((entrant) => entrant.id === slot.id)) {
    throw new HttpError(
      400,
      teams ? 'Ese equipo no juega esta competencia.' : 'Esa pareja no juega esta competencia.',
    );
  }
  const from = knockout.slots.findIndex((candidate) => slotKey(candidate) === slotKey(slot));
  if (scope.settings.seeded && from !== -1 && isFixedSeedPosition(knockout.size, from + 1)) {
    throw new HttpError(409, 'Las siembras 1 y 2 (arriba y abajo del cuadro) no se pueden mover.');
  }
  if (from !== -1) return moveSlot(knockout, position, slot);
  // Not in the bracket yet: only onto a bye.
  if (knockout.slots[position - 1]?.kind !== 'bye') {
    throw new HttpError(
      409,
      teams
        ? 'Ese equipo no está en la llave: ubícalo en una posición con bye (o vuelve a sortear).'
        : 'Esa pareja no está en la llave: ubícala en una posición con bye (o vuelve a sortear).',
    );
  }
  const slots = knockout.slots.map((candidate, index) =>
    index === position - 1 ? slot : candidate,
  );
  return { ...knockout, slots, warnings: drawWarnings(slots) };
}

export function moveKnockoutSlot(
  tournamentId: string,
  category: string,
  position: number,
  slot: BracketSlot,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const { knockout } = tournament;
  if (playsDirect(tournament)) {
    if (!knockout) throw new HttpError(409, 'Primero sortea la llave.');
    requireKnockoutNotStarted(tournament);
    if (!Number.isInteger(position) || position < 1 || position > knockout.size) {
      throw new HttpError(404, 'Posición fuera del cuadro.');
    }
    tournament.knockout = moveDirectSlot(tournament, knockout, position, slot);
    return saveScope(owner, tournament);
  }
  const groups = requireGroups(tournament);
  if (!knockout) throw new HttpError(409, 'Primero sortea o arma las llaves.');
  requireKnockoutNotStarted(tournament);
  if (!Number.isInteger(position) || position < 1 || position > knockout.size) {
    throw new HttpError(404, 'Posición fuera del cuadro.');
  }
  if (slot.kind === 'entry') {
    throw new HttpError(400, 'Esta llave se arma con los clasificados de los grupos.');
  }
  if (slot.kind === 'qualifier') {
    if (
      !Number.isInteger(slot.groupIndex) ||
      slot.groupIndex < 0 ||
      slot.groupIndex >= groups.length
    ) {
      throw new HttpError(400, 'Ese grupo no existe.');
    }
    if (slot.place > tournament.settings.qualifiersPerGroup) {
      throw new HttpError(400, 'En este torneo solo clasifica el 1.º de cada grupo.');
    }
  } else if (!knockout.slots.some((candidate) => candidate.kind === 'bye')) {
    throw new HttpError(400, 'Este cuadro no tiene byes.');
  }
  // Seeds 1 and 2 (winners of groups 1 and 2) stay at the top and the bottom.
  if (isFixedSeedPosition(knockout.size, position) || isFixedSeedSlot(slot)) {
    throw new HttpError(
      409,
      'Las siembras 1 y 2 (1.º del grupo 1 arriba y 1.º del grupo 2 abajo) no se pueden mover.',
    );
  }
  tournament.knockout = moveSlot(knockout, position, slot);
  return saveScope(owner, tournament);
}

/**
 * Checks a knockout match can take results: it exists, both players are known, and its
 * winner hasn't played the next match yet (changing it would change who is there).
 */
function requireKnockoutMatch(tournament: CategoryScope, round: number, index: number): string {
  const played = knockoutRoundsOf(tournament);
  if (!tournament.knockout || !played) {
    throw new HttpError(409, 'Primero sortea o arma las llaves.');
  }
  const match =
    Number.isInteger(round) && Number.isInteger(index)
      ? knockoutMatchAt(played, round, index)
      : undefined;
  if (!match) throw new HttpError(404, 'Partido de llaves no encontrado.');
  if (!match.playable) {
    const bye = match.entrants.some((entrant) => entrant.kind === 'bye');
    throw new HttpError(
      409,
      bye
        ? 'En este cruce hay un bye: el jugador pasa directo, no hay partido.'
        : 'Este partido aún no tiene a sus dos jugadores definidos.',
    );
  }
  if (knockoutMatchLocked(played, round, index)) {
    throw new HttpError(
      409,
      'Ya hay resultados en el partido siguiente (o en el del 3.er puesto): bórralos primero para cambiar este.',
    );
  }
  return knockoutMatchKey(round, index);
}

export function updateKnockoutSet(
  tournamentId: string,
  category: string,
  round: number,
  index: number,
  setIndex: number,
  side: 0 | 1,
  value: number | null,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  requireSingleMatch(tournament);
  const key = requireKnockoutMatch(tournament, round, index);
  tournament.knockoutResults = withSet(
    tournament.knockoutResults,
    key,
    knockoutRulesOf(tournament),
    setIndex,
    side,
    value,
  );
  return saveScope(owner, tournament);
}

export function updateKnockoutScore(
  tournamentId: string,
  category: string,
  round: number,
  index: number,
  side: 0 | 1,
  value: number | null,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  requireSingleMatch(tournament);
  const key = requireKnockoutMatch(tournament, round, index);
  tournament.knockoutResults = withScore(
    tournament.knockoutResults,
    key,
    knockoutRulesOf(tournament),
    side,
    value,
  );
  return saveScope(owner, tournament);
}

/* ---------- Cards ---------- */

/** Longest reason of a card. */
const MAX_CARD_REASON = 200;

/** A card sent: "A", or { card: "A", reason: "Lanzó la raqueta" }. */
function sentCard(value: unknown): GivenCard {
  const card = typeof value === 'string' ? value : isRecord(value) ? value.card : undefined;
  if (typeof card !== 'string' || !(MATCH_CARDS as readonly string[]).includes(card)) {
    throw new HttpError(400, `«${String(card)}» no es una tarjeta: usa A, AR1, AR2 o TO.`);
  }
  const raw = isRecord(value) ? value.reason : null;
  if (raw !== null && raw !== undefined && typeof raw !== 'string') {
    throw new HttpError(400, 'La razón de la tarjeta debe ser un texto.');
  }
  const reason = typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
  if (reason !== null && reason.length > MAX_CARD_REASON) {
    throw new HttpError(
      400,
      `La razón de la tarjeta admite hasta ${String(MAX_CARD_REASON)} caracteres.`,
    );
  }
  // A time-out has no reason.
  return { card: card as MatchCard, reason: card === 'TO' ? null : reason };
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * Sets the cards and time-out of one side of a match, each card with its reason. They go in
 * order: AR1 only after A, AR2 only after AR1 (an earlier one taken out takes the later ones
 * with it); TO once. In a team encounter they are given in each of its matches (`game`, 0-4).
 */
export function setMatchCards(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  side: 0 | 1,
  cards: unknown[],
  game?: number,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const encounterKey = scheduledMatchKey(tournament, target);
  if (tournament.modality === TEAM_MODALITY && game === undefined) {
    throw new HttpError(400, 'En equipos las tarjetas se dan en cada partido del encuentro.');
  }
  if (game !== undefined) {
    if (tournament.modality !== TEAM_MODALITY) {
      throw new HttpError(400, 'Solo los encuentros de equipos tienen partidos.');
    }
    if (!Number.isInteger(game) || game < 0 || game >= ENCOUNTER_GAMES) {
      throw new HttpError(404, 'Partido del encuentro no encontrado.');
    }
  }
  const key = game === undefined ? encounterKey : gameCardKey(encounterKey, game);
  const sent = new Map(cards.map(sentCard).map((given) => [given.card, given] as const));
  // Each yellow/red needs the card before it.
  const chosen = MATCH_CARDS.flatMap((card): GivenCard[] => {
    const given = sent.get(card);
    if (!given) return [];
    if (card === 'AR1' && !sent.has('A')) return [];
    if (card === 'AR2' && !(sent.has('A') && sent.has('AR1'))) return [];
    return [given];
  });
  const current = tournament.cards[key] ?? [[], []];
  const next: MatchCards = side === 0 ? [chosen, current[1]] : [current[0], chosen];
  const others = Object.fromEntries(
    Object.entries(tournament.cards).filter(([candidate]) => candidate !== key),
  );
  tournament.cards =
    next[0].length === 0 && next[1].length === 0 ? others : { ...others, [key]: next };
  return saveScope(owner, tournament);
}

/* ---------- Schedule ---------- */

/** Which match to schedule: a group match, or a knockout one (round 0 = first round). */
export type ScheduleTarget =
  | { phase: 'groups'; groupIndex: number; matchIndex: number }
  | { phase: 'knockout'; round: number; matchIndex: number };

/** "09:30", "18:05" (24 hours). */
const TIME_PATTERN = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Key of the schedule of a match that exists (any match can be scheduled, played or not). */
function scheduledMatchKey(tournament: CategoryScope, target: ScheduleTarget): string {
  if (target.phase === 'groups') {
    const group = requireGroups(tournament).at(target.groupIndex);
    const count = group ? pairingsFor(group.players.length).length : 0;
    if (!group || target.groupIndex < 0 || target.matchIndex < 0 || target.matchIndex >= count) {
      throw new HttpError(404, 'Partido no encontrado.');
    }
    return scheduleKey('groups', target.groupIndex, target.matchIndex);
  }
  const played = knockoutRoundsOf(tournament);
  if (!tournament.knockout || !played)
    throw new HttpError(409, 'Primero sortea o arma las llaves.');
  const match = knockoutMatchAt(played, target.round, target.matchIndex);
  if (!match) throw new HttpError(404, 'Partido de llaves no encontrado.');
  // Players still unknown is fine (the schedule can be planned ahead); a bye isn't a match.
  if (match.entrants.some((entrant) => entrant.kind === 'bye')) {
    throw new HttpError(409, 'En este cruce hay un bye: el jugador pasa directo, no hay partido.');
  }
  return scheduleKey('knockout', target.round, target.matchIndex);
}

/**
 * Sets the day, time and table of a match (each can be empty; all empty removes the
 * schedule). The table must be one of the tournament's tables.
 */
export function setMatchSchedule(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  schedule: MatchSchedule,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const key = scheduledMatchKey(tournament, target);
  const date = isoDate(schedule.date, 'fecha del partido');
  const time = schedule.time === null || schedule.time.trim() === '' ? null : schedule.time.trim();
  if (time !== null && !TIME_PATTERN.test(time)) {
    throw new HttpError(400, 'La hora debe ser de 00:00 a 23:59 (HH:MM).');
  }
  const { tables } = tournament.settings;
  if (schedule.table !== null) {
    intIn(schedule.table, 1, tables, `La mesa debe ser un número de 1 a ${String(tables)}.`);
  }
  const others = Object.fromEntries(
    Object.entries(tournament.schedule).filter(([candidate]) => candidate !== key),
  );
  tournament.schedule =
    date === null && time === null && schedule.table === null
      ? others
      : { ...others, [key]: { date, time, table: schedule.table } };
  return saveScope(owner, tournament);
}

export function setKnockoutWalkover(
  tournamentId: string,
  category: string,
  round: number,
  index: number,
  absent: 0 | 1 | null,
): TournamentView {
  const { tournament: owner, scope: tournament } = loadScope(tournamentId, category);
  const key = requireKnockoutMatch(tournament, round, index);
  tournament.knockoutResults =
    tournament.modality === TEAM_MODALITY
      ? withEncounterWalkover(tournament.knockoutResults, key, absent)
      : withWalkover(
          tournament.knockoutResults,
          key,
          knockoutRulesOf(tournament).setsPerMatch,
          absent,
        );
  return saveScope(owner, tournament);
}

/* ---------- Team encounters (Equipos) ---------- */

/** An encounter of a team competition, ready to change. */
interface EncounterTarget {
  key: string;
  phase: 'groups' | 'knockout';
  rules: GroupRules;
  teams: [Team, Team];
  result: MatchResult;
}

/**
 * The encounter a target names, with both teams known and (in the bracket) its winner not in
 * the next round yet. Only in team competitions.
 */
function requireEncounter(scope: CategoryScope, target: ScheduleTarget): EncounterTarget {
  if (scope.modality !== TEAM_MODALITY) {
    throw new HttpError(409, 'Solo los encuentros de equipos tienen alineación y partidos.');
  }
  let key: string;
  let sides: [Participant | undefined, Participant | undefined];
  if (target.phase === 'groups') {
    key = requireMatch(scope, target.groupIndex, target.matchIndex);
    const group = requireGroups(scope).at(target.groupIndex);
    const pairing = group ? pairingsFor(group.players.length)[target.matchIndex] : undefined;
    sides = [group?.players.at(pairing?.[0] ?? -1), group?.players.at(pairing?.[1] ?? -1)];
  } else {
    key = requireKnockoutMatch(scope, target.round, target.matchIndex);
    const played = knockoutRoundsOf(scope);
    const match = played ? knockoutMatchAt(played, target.round, target.matchIndex) : undefined;
    const sideOf = (entrant: Entrant | undefined) =>
      entrant?.kind === 'player' ? entrant.player : undefined;
    sides = [sideOf(match?.entrants[0]), sideOf(match?.entrants[1])];
  }
  const [home, away] = sides;
  if (!home || !away || !isTeam(home) || !isTeam(away)) {
    throw new HttpError(409, 'Este encuentro aún no tiene a sus dos equipos definidos.');
  }
  const phase = target.phase;
  const results = phase === 'groups' ? scope.results : scope.knockoutResults;
  const current = results[key];
  return {
    key,
    phase,
    rules: phase === 'groups' ? scope.settings.groupRules : knockoutRulesOf(scope),
    teams: [home, away],
    result: { ...current, sets: [], games: current?.games ?? [] },
  };
}

/** Writes an encounter's result back. */
function storeEncounter(scope: CategoryScope, target: EncounterTarget, result: MatchResult): void {
  if (target.phase === 'groups') scope.results = { ...scope.results, [target.key]: result };
  else scope.knockoutResults = { ...scope.knockoutResults, [target.key]: result };
}

function requireNoTeamWalkover(result: MatchResult): void {
  if (result.walkover !== undefined) {
    throw new HttpError(
      409,
      'El encuentro está marcado como W.O.: deshazlo para cargar la alineación o los partidos.',
    );
  }
}

const EMPTY_LINEUP: TeamLineup = {
  abc: null,
  players: [null, null],
  doubles: [null, null],
  chosen: [null, null],
};

/**
 * A new lineup may only change who plays the matches not started yet: a match with results
 * keeps its players.
 */
function requireStartedGamesKept(
  system: TeamSystem,
  result: MatchResult,
  next: TeamLineup,
  rules: GroupRules,
): void {
  const before = encounterPlayers(system, result.lineup ?? EMPTY_LINEUP);
  const after = encounterPlayers(system, next);
  const games = result.games ?? [];
  before.forEach((players, index) => {
    const started = summarizeMatch(games[index] ?? undefined, rules).started;
    if (started && JSON.stringify(players) !== JSON.stringify(after[index])) {
      throw new HttpError(
        409,
        `El partido ${String(index + 1)} ya tiene resultados: bórralos antes de cambiar a quienes lo juegan.`,
      );
    }
  });
}

/** The toss must be told first: it says which team plays with A, B, C and which with X, Y, Z. */
function requireToss(lineup: TeamLineup): 0 | 1 {
  if (lineup.abc === null) {
    throw new HttpError(
      409,
      'Primero indica el sorteo del encuentro: qué equipo es ABC y cuál es XYZ.',
    );
  }
  return lineup.abc;
}

/**
 * The toss on the lineup sheet: which team (side of the match) is ABC; the other is XYZ. It
 * can be corrected while no match of the encounter has results (the lineups entered stay,
 * in the same order, with the other letters); null takes it out, only with nothing entered.
 */
export function setEncounterToss(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  abc: 0 | 1 | null,
): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  const encounter = requireEncounter(scope, target);
  const { result, rules } = encounter;
  requireNoTeamWalkover(result);
  const lineup = structuredClone(result.lineup ?? EMPTY_LINEUP);
  if (lineup.abc === abc) return saveScope(owner, scope);
  const started = (result.games ?? []).some(
    (game) => summarizeMatch(game ?? undefined, rules).started,
  );
  if (started) {
    throw new HttpError(
      409,
      'El encuentro ya tiene resultados: bórralos antes de cambiar el sorteo.',
    );
  }
  const entered =
    lineup.players.some(Boolean) ||
    lineup.doubles.some(Boolean) ||
    lineup.chosen.some((id) => id !== null);
  if (abc === null && entered) {
    throw new HttpError(409, 'Quita primero las alineaciones para borrar el sorteo.');
  }
  lineup.abc = abc;
  storeEncounter(scope, encounter, { ...result, lineup });
  return saveScope(owner, scope);
}

/**
 * Sets the lineup one team handed in (its players in positions A, B, C, or X, Y, Z; two in
 * Corbillon), by player id in position order; null takes it out. Its doubles (and the one
 * chosen for «A o B» / «X o Y») stay if they still fit the new lineup.
 */
export function setEncounterLineup(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  side: 0 | 1,
  playerIds: string[] | null,
): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  const encounter = requireEncounter(scope, target);
  const { result } = encounter;
  requireNoTeamWalkover(result);
  const system = scope.settings.teamSystem;
  const team = encounter.teams[side];
  const members = team.members.map(({ id }) => id);
  const lineup = structuredClone(result.lineup ?? EMPTY_LINEUP);
  requireToss(lineup);
  if (playerIds !== null) {
    const problem = lineupProblem(system, members, playerIds);
    if (problem) throw new HttpError(400, `${team.name}: ${problem}.`);
  }
  lineup.players[side] = playerIds;
  const doubles = lineup.doubles[side];
  if (
    playerIds === null ||
    (doubles && doublesProblem(system, members, playerIds, [...doubles]) !== null)
  ) {
    lineup.doubles[side] = null;
  }
  const chosen = lineup.chosen[side];
  if (playerIds === null || (chosen !== null && !playerIds.slice(0, 2).includes(chosen))) {
    lineup.chosen[side] = null;
  }
  requireStartedGamesKept(system, result, lineup, encounter.rules);
  storeEncounter(scope, encounter, { ...result, lineup });
  return saveScope(owner, scope);
}

/**
 * Sets who plays the doubles for one team (two player ids; in the Olímpico systems, C with A or
 * B), once its lineup is known; null takes them out.
 */
export function setEncounterDoubles(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  side: 0 | 1,
  playerIds: string[] | null,
): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  const encounter = requireEncounter(scope, target);
  const { result } = encounter;
  requireNoTeamWalkover(result);
  const system = scope.settings.teamSystem;
  const team = encounter.teams[side];
  const lineup = structuredClone(result.lineup ?? EMPTY_LINEUP);
  requireToss(lineup);
  const players = lineup.players[side];
  if (!players) {
    throw new HttpError(409, `Primero carga la alineación de ${team.name}.`);
  }
  if (playerIds !== null) {
    const members = team.members.map(({ id }) => id);
    const problem = doublesProblem(system, members, players, playerIds);
    if (problem) throw new HttpError(400, `${team.name}: ${problem}.`);
  }
  const first = playerIds?.at(0);
  const second = playerIds?.at(1);
  lineup.doubles[side] = first !== undefined && second !== undefined ? [first, second] : null;
  requireStartedGamesKept(system, result, lineup, encounter.rules);
  storeEncounter(scope, encounter, { ...result, lineup });
  return saveScope(owner, scope);
}

/**
 * Copa olímpica: sets who plays «A o B» (the ABC team, match 4) or «X o Y» (the XYZ team, match
 * 5) for one side of the match, as the referee enters it: A or B (X or Y) of the lineup,
 * whether or not they played the doubles; null takes it out.
 */
export function setEncounterChosen(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  side: 0 | 1,
  playerId: string | null,
): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  const encounter = requireEncounter(scope, target);
  const { result } = encounter;
  requireNoTeamWalkover(result);
  const system = scope.settings.teamSystem;
  const team = encounter.teams[side];
  const lineup = structuredClone(result.lineup ?? EMPTY_LINEUP);
  const abc = requireToss(lineup);
  const players = lineup.players[side];
  if (!players) {
    throw new HttpError(409, `Primero carga la alineación de ${team.name}.`);
  }
  if (playerId !== null) {
    const problem = chosenProblem(system, lettersOf(side, abc), players, playerId);
    if (problem) throw new HttpError(400, `${team.name}: ${problem}.`);
  }
  lineup.chosen[side] = playerId;
  requireStartedGamesKept(system, result, lineup, encounter.rules);
  storeEncounter(scope, encounter, { ...result, lineup });
  return saveScope(owner, scope);
}

/**
 * Changes one match of an encounter with `change` (a set, the final score or a walkover, as
 * single matches are entered). Its players must be known, and the encounter must not be
 * decided before it (the matches after a team won 3 aren't played).
 */
function updateEncounterGame(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  game: number,
  change: (results: Results, key: string, rules: GroupRules) => Results,
): TournamentView {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  const encounter = requireEncounter(scope, target);
  const { result, rules } = encounter;
  requireNoTeamWalkover(result);
  if (!Number.isInteger(game) || game < 0 || game >= ENCOUNTER_GAMES) {
    throw new HttpError(404, 'Partido del encuentro no encontrado.');
  }
  const system = scope.settings.teamSystem;
  const [home, away] = encounterPlayers(system, result.lineup ?? EMPTY_LINEUP)[game] ?? [];
  if (!home || !away) {
    throw new HttpError(
      409,
      'Primero carga quién juega este partido en los dos equipos (alineación, dobles o «A o B» / «X o Y»).',
    );
  }
  const games = Array.from(
    { length: ENCOUNTER_GAMES },
    (_, index) => result.games?.[index] ?? null,
  );
  const before = summarizeMatch({ sets: [], games: games.slice(0, game) }, rules);
  if (before.finished) {
    throw new HttpError(409, 'El encuentro ya está decidido: este partido no se juega.');
  }
  const key = String(game);
  const current = games[game];
  const changed = change(current ? { [key]: current } : {}, key, rules)[key];
  games[game] = changed ?? null;
  // Trailing empty matches aren't kept.
  while (games.length > 0 && games.at(-1) === null) games.pop();
  storeEncounter(scope, encounter, { ...result, games });
  return saveScope(owner, scope);
}

export function setEncounterGameSet(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  game: number,
  setIndex: number,
  side: 0 | 1,
  value: number | null,
): TournamentView {
  return updateEncounterGame(tournamentId, category, target, game, (results, key, rules) =>
    withSet(results, key, rules, setIndex, side, value),
  );
}

export function setEncounterGameScore(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  game: number,
  side: 0 | 1,
  value: number | null,
): TournamentView {
  return updateEncounterGame(tournamentId, category, target, game, (results, key, rules) =>
    withScore(results, key, rules, side, value),
  );
}

/** A player (or doubles) of one match didn't show up: that match is lost by W.O. */
export function setEncounterGameWalkover(
  tournamentId: string,
  category: string,
  target: ScheduleTarget,
  game: number,
  absent: 0 | 1 | null,
): TournamentView {
  return updateEncounterGame(tournamentId, category, target, game, (results, key, rules) =>
    withWalkover(results, key, rules.setsPerMatch, absent),
  );
}

/* ---------- From the live scoreboard (Transmisión) ---------- */

/** What a match's live scoreboard decided: its closed sets, or who didn't show up. */
export interface BoardResult {
  /** Best of N the scoreboard played (must be the tournament's for that match). */
  bestOf: number;
  /** Scores of the sets closed on the scoreboard («Siguiente set» / «Terminar partido»). */
  sets: [number, number][];
  /** The side that didn't show up (W.O.), or null. */
  absent: 0 | 1 | null;
}

/** The result a scoreboard gives, as the tournament keeps it (null: nothing decided yet). */
function resultFromBoard(board: BoardResult, rules: GroupRules): MatchResult | null {
  if (board.bestOf !== rules.setsPerMatch) {
    throw new HttpError(
      409,
      `El marcador se jugó al mejor de ${String(board.bestOf)} y el torneo es al mejor de ${String(rules.setsPerMatch)}: carga el resultado a mano.`,
    );
  }
  const sets = emptySets(rules);
  if (board.absent !== null) return { sets, walkover: board.absent };
  if (board.sets.length === 0) return null;
  if (rules.scoring === 'sets') {
    const won: [number, number] = [0, 0];
    for (const [a, b] of board.sets) won[a > b ? 0 : 1] += 1;
    return { sets, score: won };
  }
  return { sets: sets.map((empty, index) => board.sets[index] ?? empty) };
}

/**
 * Writes what a match's live scoreboard decided as the match's result (it replaces what was
 * entered): its closed sets, or the W.O. In a team encounter, `game` is its match (0-4). The
 * same checks as entering it by hand: a 409/404 says why it couldn't be written.
 */
export function setResultFromBoard(
  tournamentId: string,
  category: string,
  match: ScheduleTarget | { phase: 'thirdPlace' },
  game: number | null,
  board: BoardResult,
): void {
  const { tournament: owner, scope } = loadScope(tournamentId, category);
  // The match for 3rd place goes with the final's round, as the second match of it.
  const target: ScheduleTarget =
    match.phase === 'thirdPlace'
      ? {
          phase: 'knockout',
          round: (knockoutRoundsOf(scope)?.rounds.length ?? 0) - 1,
          matchIndex: 1,
        }
      : match;
  const replace = (results: Results, key: string, rules: GroupRules): Results => {
    const result = resultFromBoard(board, rules);
    const others = Object.fromEntries(
      Object.entries(results).filter(([candidate]) => candidate !== key),
    );
    return result ? { ...others, [key]: result } : others;
  };
  if (scope.modality === TEAM_MODALITY) {
    if (game === null) {
      throw new HttpError(400, 'En equipos se carga cada partido del encuentro.');
    }
    updateEncounterGame(tournamentId, category, target, game, replace);
    return;
  }
  if (target.phase === 'groups') {
    const key = requireMatch(scope, target.groupIndex, target.matchIndex);
    scope.results = replace(scope.results, key, scope.settings.groupRules);
  } else {
    const key = requireKnockoutMatch(scope, target.round, target.matchIndex);
    scope.knockoutResults = replace(scope.knockoutResults, key, knockoutRulesOf(scope));
  }
  saveScope(owner, scope);
}

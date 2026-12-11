// Saving the event's program (Programación): one grid of days × time rows × tables shared by
// every competition, edited from each category, and that category's short code. Everything
// sent is checked against the drawn groups (doubles: their pairs' bracket) before it replaces
// the program; the matches then take their day, time and table from it (tournament.view.ts).

import { pairingsFor } from '../domain/groupStage.ts';
import { bracketSize } from '../domain/knockout.ts';
import { HttpError } from '../httpError.ts';
import {
  competitionsOf,
  DEFAULT_PROGRAM_MINUTES,
  directEntrants,
  isDirectKnockout,
  isTeamCompetition,
  playsDirect,
  scopeOf,
  type Program,
  type ProgramDay,
  type ProgramItem,
  type ProgramRow,
} from '../models/tournament.ts';
import { findTournament, saveTournament } from '../repositories/tournament.repository.ts';
import { tournamentView, type TournamentView } from './tournament.view.ts';

const MAX_DAYS = 31;
const MAX_ROWS = 80;
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** Letters, digits and spaces, up to 8 ("IM", "WS", "DX", "IF 19"). */
const CODE = /^[\p{L}\p{N} ]{1,8}$/u;

type Json = Record<string, unknown>;

const isObject = (value: unknown): value is Json =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function text(value: unknown, message: string, max = 40): string {
  if (typeof value !== 'string' || value.trim() === '' || value.length > max) {
    throw new HttpError(400, message);
  }
  return value.trim();
}

function time(value: unknown, where: string): string {
  if (typeof value !== 'string' || !TIME.test(value)) {
    throw new HttpError(400, `${where}: la hora debe ser de 00:00 a 23:59 (HH:MM).`);
  }
  return value;
}

function date(value: unknown): string {
  const parsed = typeof value === 'string' ? new Date(`${value}T00:00:00Z`) : null;
  if (
    typeof value !== 'string' ||
    !DATE.test(value) ||
    !parsed ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new HttpError(400, 'Cada día de la programación necesita una fecha válida (AAAA-MM-DD).');
  }
  return value;
}

/**
 * What a competition has drawn: matches per group (in order of play) and its bracket size;
 * `byEncounter`, Equipos: its groups are programmed encounter by encounter, never whole.
 */
interface Drawn {
  groupMatches: number[];
  bracket: number;
  byEncounter: boolean;
}

const isIndex = (value: unknown, below: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= 0 && value < below;

function item(
  value: unknown,
  competitions: Map<string, Drawn | string>,
  where: string,
): ProgramItem {
  if (!isObject(value)) throw new HttpError(400, `${where}: celda no válida.`);
  const competition = typeof value.competition === 'string' ? value.competition : '';
  if (!competitions.has(competition)) {
    throw new HttpError(400, `${where}: el torneo no tiene la competencia «${competition}».`);
  }
  // The program is made once the groups are drawn (doubles: with 2 pairs): it places real
  // groups, matches and rounds. Before that, the map holds why not.
  const drawn = competitions.get(competition);
  if (drawn === undefined || typeof drawn === 'string') {
    throw new HttpError(400, `${where}: «${competition}» ${drawn ?? 'no se puede programar'}.`);
  }
  if (value.kind === 'group' || value.kind === 'match') {
    const { groupIndex } = value;
    if (!isIndex(groupIndex, drawn.groupMatches.length)) {
      throw new HttpError(
        400,
        `${where}: «${competition}» tiene ${String(drawn.groupMatches.length)} grupos.`,
      );
    }
    if (value.kind === 'group') {
      if (drawn.byEncounter) {
        throw new HttpError(
          400,
          `${where}: «${competition}» se programa por encuentro, no por grupo completo.`,
        );
      }
      return { kind: 'group', competition, groupIndex };
    }
    const { matchIndex } = value;
    if (!isIndex(matchIndex, drawn.groupMatches[groupIndex] ?? 0)) {
      throw new HttpError(
        400,
        `${where}: el grupo ${String(groupIndex + 1)} no tiene ese partido.`,
      );
    }
    return { kind: 'match', competition, groupIndex, matchIndex };
  }
  if (value.kind === 'round') {
    const { players } = value;
    const thirdPlace = value.thirdPlace === true;
    if (
      typeof players !== 'number' ||
      !Number.isInteger(players) ||
      players < 2 ||
      players > drawn.bracket ||
      (players & (players - 1)) !== 0 ||
      (thirdPlace && players !== 2)
    ) {
      throw new HttpError(400, `${where}: la ronda de llaves no es válida.`);
    }
    return thirdPlace
      ? { kind: 'round', competition, players, thirdPlace }
      : { kind: 'round', competition, players };
  }
  throw new HttpError(
    400,
    `${where}: una celda lleva un grupo, un partido de grupo o una ronda de llaves.`,
  );
}

function row(
  value: unknown,
  tables: number,
  competitions: Map<string, Drawn | string>,
  day: string,
): ProgramRow {
  if (!isObject(value)) throw new HttpError(400, `${day}: fila no válida.`);
  const start = time(value.start, day);
  const end = value.end === null || value.end === undefined ? null : time(value.end, day);
  if (end !== null && end <= start) {
    throw new HttpError(400, `${day}: la fila de las ${start} termina antes de empezar.`);
  }
  const where = `${day}, ${start}`;
  const pause =
    value.pause === null || value.pause === undefined
      ? null
      : text(value.pause, `${where}: escribe el texto de la pausa (hasta 60 letras).`, 60);
  const cells: ProgramRow['cells'] = {};
  const sent = isObject(value.cells) ? value.cells : {};
  if (pause !== null && Object.keys(sent).length > 0) {
    throw new HttpError(400, `${where}: una fila de pausa no tiene partidos.`);
  }
  for (const [table, content] of Object.entries(sent)) {
    const number = Number(table);
    if (!Number.isInteger(number) || number < 1 || number > tables) {
      throw new HttpError(
        400,
        `${where}: la mesa ${table} no existe (el torneo tiene ${String(tables)}).`,
      );
    }
    cells[String(number)] = item(content, competitions, `${where}, mesa ${table}`);
  }
  return { id: text(value.id, `${where}: falta el id de la fila.`), start, end, pause, cells };
}

/** The program sent, checked against the tournament's tables and competitions. */
function checkedProgram(
  value: unknown,
  tables: number,
  competitions: Map<string, Drawn | string>,
): Program {
  const daysSent = isObject(value) && Array.isArray(value.days) ? value.days : null;
  if (!daysSent) throw new HttpError(400, '«program» debe ser { days: [...] }.');
  if (daysSent.length > MAX_DAYS) {
    throw new HttpError(400, `La programación admite hasta ${String(MAX_DAYS)} días.`);
  }
  const days = daysSent.map((sent): ProgramDay => {
    if (!isObject(sent) || !Array.isArray(sent.rows)) throw new HttpError(400, 'Día no válido.');
    const day = date(sent.date);
    if (sent.rows.length > MAX_ROWS) {
      throw new HttpError(400, `${day}: hasta ${String(MAX_ROWS)} filas por día.`);
    }
    return {
      id: text(sent.id, `${day}: falta el id del día.`),
      date: day,
      rows: sent.rows.map((entry) => row(entry, tables, competitions, day)),
    };
  });
  if (new Set(days.map((day) => day.date)).size !== days.length) {
    throw new HttpError(400, 'Hay dos días con la misma fecha en la programación.');
  }
  // Each day and each row of a day is told apart by its id.
  if (new Set(days.map((day) => day.id)).size !== days.length) {
    throw new HttpError(400, 'Hay dos días con el mismo id en la programación.');
  }
  for (const day of days) {
    if (new Set(day.rows.map((entry) => entry.id)).size !== day.rows.length) {
      throw new HttpError(400, `${day.date}: hay dos filas con el mismo id.`);
    }
  }
  return { days, minutes: checkedMinutes(isObject(value) ? value.minutes : undefined) };
}

/**
 * Lengths of a match, of a whole group and of an encounter (Equipos), in minutes (5 to 8
 * hours); defaults if not sent (the encounter's alone too, for clients that don't send it).
 */
function checkedMinutes(value: unknown): Program['minutes'] {
  if (value === undefined || value === null) return { ...DEFAULT_PROGRAM_MINUTES };
  const sent = isObject(value) ? value : {};
  const minutes = (entry: unknown, label: string) => {
    if (typeof entry !== 'number' || !Number.isInteger(entry) || entry < 5 || entry > 480) {
      throw new HttpError(400, `La duración de ${label} debe ser de 5 a 480 minutos.`);
    }
    return entry;
  };
  return {
    match: minutes(sent.match, 'un partido'),
    group: minutes(sent.group, 'un grupo'),
    encounter:
      sent.encounter === undefined
        ? DEFAULT_PROGRAM_MINUTES.encounter
        : minutes(sent.encounter, 'un encuentro'),
  };
}

/** The competition's short code: 1 to 8 letters or digits, or null/"" for the default. */
function checkedCode(value: unknown): string | null {
  if (value === undefined || value === null || value === '') return null;
  if (typeof value !== 'string' || !CODE.test(value.trim())) {
    throw new HttpError(400, 'El código del evento debe tener de 1 a 8 letras o números.');
  }
  return value.trim().toLocaleUpperCase('es');
}

/**
 * Replaces the event's program, edited from a competition (once its groups are drawn), and
 * that competition's short code. The grid is shared: every cell is checked against its own
 * competition's draw.
 */
export function saveProgram(
  tournamentId: string,
  competition: string,
  program: unknown,
  code: unknown,
): TournamentView {
  const tournament = findTournament(tournamentId);
  if (!tournament) throw new HttpError(404, 'Torneo no encontrado.');
  if (!competitionsOf(tournament.settings).some((entry) => entry.key === competition)) {
    throw new HttpError(404, `El torneo no tiene la competencia «${competition}».`);
  }
  // Every competition with its draw: the grid is shared, so a row can hold several categories.
  const drawn = new Map(
    competitionsOf(tournament.settings).map((competition): [string, Drawn | string] => {
      const { key } = competition;
      const scope = scopeOf(tournament, key);
      const { groups, knockout } = scope;
      // Doubles (and Equipos with 1 or 2 teams: the final) have no groups: their rounds go in
      // once there are 2 pairs or teams (the bracket they make, or the one drawn).
      if (playsDirect(scope)) {
        const entrants = directEntrants(scope).length;
        if (!knockout && entrants < 2) {
          return [
            key,
            isDirectKnockout(competition) ? 'aún no tiene 2 parejas' : 'aún no tiene 2 equipos',
          ];
        }
        return [
          key,
          {
            groupMatches: [],
            bracket: knockout?.size ?? bracketSize(entrants),
            byEncounter: isTeamCompetition(competition),
          },
        ];
      }
      if (!groups || groups.length === 0) return [key, 'aún no tiene grupos sorteados'];
      return [
        key,
        {
          groupMatches: groups.map((group) => pairingsFor(group.players.length).length),
          bracket:
            knockout?.size ?? bracketSize(groups.length * tournament.settings.qualifiersPerGroup),
          byEncounter: isTeamCompetition(competition),
        },
      ];
    }),
  );
  const checked = checkedProgram(program, tournament.settings.tables, drawn);
  const eventCode = checkedCode(code);
  tournament.program = checked;
  const others = Object.entries(tournament.eventCodes).filter(([key]) => key !== competition);
  tournament.eventCodes = Object.fromEntries(
    eventCode === null ? others : [...others, [competition, eventCode]],
  );
  saveTournament(tournament);
  return tournamentView(tournament);
}

// The event's program (Programación): what each table plays in each time row of each day, for
// every competition (a row can mix categories). From it, every match gets its day, time and table: a group's matches are played
// where the group is placed, and a knockout round's matches fill that round's cells in order
// (by day, time and table), the first match in the first cell.

import type { Program, ProgramItem } from '../models/tournament.ts';

/** Where and when a match is played, as the program says. */
export interface ProgramSlot {
  date: string;
  /** HH:MM: start of the time row. */
  time: string;
  /** HH:MM: end of the time row, if given. */
  end: string | null;
  table: number;
}

/** Key of a knockout round of a competition in the program. */
export function roundKey(competition: string, players: number, thirdPlace = false): string {
  return `${competition}|${String(players)}${thirdPlace ? '|3' : ''}`;
}

/** Key of a group of a competition in the program. */
export function groupKey(competition: string, groupIndex: number): string {
  return `${competition}|g${String(groupIndex)}`;
}

/** Key of one match of a group in the program. */
export function groupMatchKey(competition: string, groupIndex: number, matchIndex: number): string {
  return `${groupKey(competition, groupIndex)}|m${String(matchIndex)}`;
}

/** Every cell of the program with what it holds, in order: by day, then time, then table. */
export function programCells(program: Program): { item: ProgramItem; slot: ProgramSlot }[] {
  const days = program.days.toSorted((a, b) => a.date.localeCompare(b.date));
  return days.flatMap((day) =>
    day.rows
      .filter((row) => row.pause === null)
      .toSorted((a, b) => a.start.localeCompare(b.start))
      .flatMap((row) =>
        Object.entries(row.cells)
          .map(([table, item]) => ({ table: Number(table), item }))
          .filter((cell): cell is { table: number; item: ProgramItem } => cell.item !== undefined)
          .toSorted((a, b) => a.table - b.table)
          .map(({ table, item }) => ({
            item,
            slot: { date: day.date, time: row.start, end: row.end, table },
          })),
      ),
  );
}

/**
 * The program read for the matches: where each group plays (its first cell, if it takes
 * several rows) and the cells of each knockout round, in order.
 */
export interface ProgramPlan {
  groups: Map<string, ProgramSlot>;
  /** Group matches placed on their own (they win over their group's cell). */
  matches: Map<string, ProgramSlot>;
  rounds: Map<string, ProgramSlot[]>;
}

/** The program with the cells of each moved competition under its new key (old → new). */
export function withMovedCompetitions(program: Program, moves: Map<string, string>): Program {
  if (moves.size === 0) return program;
  return {
    ...program,
    days: program.days.map((day) => ({
      ...day,
      rows: day.rows.map((row) => ({
        ...row,
        cells: Object.fromEntries(
          Object.entries(row.cells).map(([table, item]) => [
            table,
            item && { ...item, competition: moves.get(item.competition) ?? item.competition },
          ]),
        ),
      })),
    })),
  };
}

export function programPlan(program: Program): ProgramPlan {
  const groups = new Map<string, ProgramSlot>();
  const matches = new Map<string, ProgramSlot>();
  const rounds = new Map<string, ProgramSlot[]>();
  for (const { item, slot } of programCells(program)) {
    if (item.kind === 'group') {
      const key = groupKey(item.competition, item.groupIndex);
      if (!groups.has(key)) groups.set(key, slot);
    } else if (item.kind === 'match') {
      const key = groupMatchKey(item.competition, item.groupIndex, item.matchIndex);
      if (!matches.has(key)) matches.set(key, slot);
    } else {
      const key = roundKey(item.competition, item.players, item.thirdPlace === true);
      rounds.set(key, [...(rounds.get(key) ?? []), slot]);
    }
  }
  return { groups, matches, rounds };
}

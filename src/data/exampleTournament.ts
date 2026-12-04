// Seed data: the table tennis sample tournament the frontend shows ("Open Nacional 2026").
// Created on start in an empty database (not in production): db/setup.ts.

import { randomUUID } from 'node:crypto';
import { DEFAULT_GROUP_SIZE, DEFAULT_RULES } from '../domain/groupStage.ts';
import { INDIVIDUAL_ONLY, type Player } from '../domain/players.ts';
import { DEFAULT_TEAM_SYSTEM } from '../domain/teams.ts';
import type { TournamentSettings } from '../models/tournament.ts';

/** Listed by ranking; `bib` is the registration number (Nr.), independent of ranking. */
const EXAMPLE_ROWS: Pick<Player, 'bib' | 'name' | 'delegation' | 'ranking'>[] = [
  { bib: 7, name: 'Carlos Silva', delegation: 'Club Universitario', ranking: 2150 },
  { bib: 12, name: 'Marcos Ruiz', delegation: 'TM Los Andes', ranking: 2080 },
  { bib: 3, name: 'Andrés Peña', delegation: 'Club Central', ranking: 1990 },
  { bib: 15, name: 'Diego Rojas', delegation: 'Club Universitario', ranking: 1945 },
  { bib: 1, name: 'Javier Morales', delegation: 'Academia Spin', ranking: 1890 },
  { bib: 9, name: 'Luis Herrera', delegation: 'TM Los Andes', ranking: 1860 },
  { bib: 4, name: 'Sebastián Castro', delegation: 'Club Central', ranking: 1820 },
  { bib: 11, name: 'Mateo Vargas', delegation: 'Academia Spin', ranking: 1795 },
  { bib: 14, name: 'Nicolás Torres', delegation: 'Liga del Valle', ranking: 1740 },
  { bib: 2, name: 'Felipe Ortiz', delegation: 'Club Universitario', ranking: 1702 },
  { bib: 16, name: 'Tomás Díaz', delegation: 'Liga del Valle', ranking: 1650 },
  { bib: 5, name: 'Julián Mejía', delegation: 'Club Central', ranking: 1620 },
  { bib: 10, name: 'Ricardo Salas', delegation: 'TM Los Andes', ranking: 1580 },
  { bib: 6, name: 'Pablo Navarro', delegation: 'Academia Spin', ranking: 1540 },
  { bib: 13, name: 'Esteban Ríos', delegation: 'Liga del Valle', ranking: 1500 },
  { bib: 8, name: 'Gabriel Ramos', delegation: 'Academia Spin', ranking: null },
];

/** Short code of each example delegation (as in the federation's lists). */
const CODES: Record<string, string> = {
  'Club Universitario': 'CUN',
  'TM Los Andes': 'AND',
  'Club Central': 'CEN',
  'Academia Spin': 'SPI',
  'Liga del Valle': 'VAL',
};

/** Men's singles, open category: everyone plays individual only (new ids each time). */
export const examplePlayers = (): Player[] =>
  EXAMPLE_ROWS.map((row) => ({
    id: randomUUID(),
    ...row,
    delegationCode: CODES[row.delegation] ?? null,
    gender: 'M',
    category: 'Mayores',
    modalities: { ...INDIVIDUAL_ONLY },
  }));

export const EXAMPLE_SETTINGS: TournamentSettings = {
  sport: 'Tenis de mesa',
  format: 'Grupos + eliminación',
  modalities: ['Individual'],
  categories: ['Mayores'],
  divisions: ['Masculino'],
  startDate: '2026-11-15',
  endDate: '2026-11-16',
  location: 'Coliseo Central',
  tables: 8,
  defaultGroupSize: DEFAULT_GROUP_SIZE,
  qualifiersPerGroup: 2,
  seeded: true,
  groupRules: DEFAULT_RULES,
  knockoutSetsPerMatch: 5,
  thirdPlaceMatch: false,
  teamSystem: DEFAULT_TEAM_SYSTEM,
};

export const EXAMPLE_TOURNAMENT = {
  id: 'open-nacional-2026',
  name: 'Open Nacional 2026',
} as const;

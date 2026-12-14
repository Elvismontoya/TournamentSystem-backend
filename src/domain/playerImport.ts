// Reads a player list from spreadsheet rows (Excel or CSV, already split into cells by the
// frontend), as federations send them: columns are found by their header (NUMBER, NOMBRE,
// LIGA, CODIGO, GENERO, TEAM, IND, DB, DX, CATEG, RANKING…), in any order. CATEG is the
// player's own category (JUVENIL = U15, PREJUVENIL = U13); an X under SUB 11 … SUB 21 (or
// U11 … U21), Mayores or Libre (integrado, its own category) signs them up for that category too. A list without
// a header row is read as "name, delegation, ranking". DB and DX hold the player's doubles and
// mixed doubles label ("DM1", "DX2": see domain/pairs.ts) and TEAM the player's team code (the
// teammates share it: see domain/teams.ts); a row without an X in IND and without DB, DX nor
// TEAM plays nothing and is skipped. Other lists (the clubs' own) say "NOMBRE Y APELLIDO",
// put the category's name or a 0 (not signed up) under U11 … LIBRE, have numbered rows still
// empty and a legend at the bottom (BYE…): those rows are left out. Pure functions.

import { pairLabelOf } from './pairs.ts';
import { delegationCodeOf, nameKey, type Gender, type NewPlayer } from './players.ts';
import { teamLabelOf } from './teams.ts';

type Column =
  | 'bib'
  | 'name'
  | 'delegation'
  | 'code'
  | 'gender'
  | 'individual'
  | 'doubles'
  | 'mixed'
  | 'team'
  | 'category'
  | 'ranking';

/**
 * Headers of a column with the whole name: it wins over a lone "NOMBRE" (some lists have one
 * at the end, with notes).
 */
const FULL_NAME_HEADERS = new Set([
  'nombreyapellido',
  'nombreyapellidos',
  'nombresyapellidos',
  'apellidoynombre',
  'apellidosynombre',
  'apellidosynombres',
]);

/** Header texts (lowercase, without accents, spaces or symbols) for each column. */
const HEADERS: Record<Column, string[]> = {
  bib: ['number', 'numero', 'nr', 'no', 'num', 'dorsal'],
  name: ['nombre', 'nombres', 'jugador', 'name', 'nombrecompleto', ...FULL_NAME_HEADERS],
  delegation: ['liga', 'delegacion', 'club', 'equipodelegacion'],
  code: ['codigo', 'cod', 'code'],
  gender: ['genero', 'sexo', 'rama', 'gender'],
  individual: ['ind', 'individual', 'sencillos', 'singles'],
  doubles: ['db', 'dobles', 'doubles'],
  mixed: ['dx', 'mixtos', 'doblesmixtos', 'mixed'],
  // Not "equipo": some lists call the club that way.
  team: ['team', 'teams', 'codigoequipo', 'codequipo'],
  // The template says "CATEGORÍA PROPIA DEL JUGADOR" (the others, signed up for, take an X).
  category: [
    'categ',
    'categoria',
    'cat',
    'category',
    'categoriapropia',
    'categoriapropiadeljugador',
  ],
  ranking: ['rkpoints', 'rkpuntos', 'ranking', 'rank', 'puntos', 'puntosranking'],
};

/** Lowercase, without accents and without anything that isn't a letter or digit. */
function key(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function columnOf(header: string): Column | null {
  const normalized = key(header);
  for (const [column, names] of Object.entries(HEADERS) as [Column, string[]][]) {
    if (names.includes(normalized)) return column;
  }
  return null;
}

/** Ages of the categories offered today ("U11"… in the catalog). */
const AGES = ['11', '13', '15', '19', '21'];

/**
 * Age categories offered today (they will come from the Categoría table). The federation's
 * lists still say "SUB 11": it and "U11" are the same category.
 */
const CATEGORY_NAMES: Record<string, string> = {
  ...Object.fromEntries(AGES.flatMap((age) => [`sub${age}`, `u${age}`].map((k) => [k, `U${age}`]))),
  mayores: 'Mayores',
  // Libre (integrado): men and women together, not Mayores (apart).
  libre: 'Libre',
  libreintegrado: 'Libre',
  abiertointegrado: 'Libre',
  integrado: 'Libre',
  mayoreslibre: 'Mayores',
  // The federation's names in CATEG.
  prejuvenil: 'U13',
  juvenil: 'U15',
};

/**
 * Headers of the columns marking (with an X) the categories a player signs up for:
 * SUB 11 … SUB 21 (or U11 … U21), Mayores and Libre (integrado: not Mayores).
 */
const SIGN_UP_HEADERS = new Set([
  ...AGES.flatMap((age) => [`sub${age}`, `u${age}`]),
  'libre',
  'libreintegrado',
  'mayores',
]);

/** "SUB11", "sub-11", "Sub 11", "U-11" → "U11"; anything not in the catalog is kept as written. */
export function categoryName(text: string): string | null {
  const trimmed = text.trim();
  if (trimmed === '') return null;
  return CATEGORY_NAMES[key(trimmed)] ?? trimmed;
}

function genderOf(text: string): Gender | null | 'invalid' {
  const value = key(text);
  if (value === '') return null;
  if (['f', 'fem', 'femenino', 'mujer', 'dama', 'damas'].includes(value)) return 'F';
  if (['m', 'masc', 'masculino', 'hombre', 'varon', 'varones', 'h'].includes(value)) return 'M';
  return 'invalid';
}

/** An IND cell: empty = doesn't play individual; anything else ("X", "x") = plays. */
const marked = (text: string) => text.trim() !== '';

/** A category cell: an X or the category's name signs up; empty or a 0 doesn't. */
const signedUpIn = (text: string) => marked(text) && text.trim() !== '0';

/**
 * The league's code as written, or null when the cell only repeats the league's name and that
 * name has spaces or signs, so it is no code ("Elites de oriente Rionegro"): the league keeps
 * its name, without a code. A single word too long ("ANGELÓPOLIS") still is one, to replace.
 */
function codeOf(code: string, delegation: string): string | null {
  if (nameKey(code) === nameKey(delegation) && /[^\p{L}\p{N}]/u.test(code)) return null;
  return delegationCodeOf(code);
}

export interface PlayerRowsResult {
  /** Players of individual, doubles, mixed doubles or teams (their `modalities` say which). */
  players: NewPlayer[];
  /** One message per row that can't be read ("Fila 4: …", as numbered in the sheet). */
  errors: string[];
  /** Rows without an X in IND nor a DB, DX or TEAM code: they play nothing. */
  skipped: number;
}

/**
 * Reads the rows of the first sheet. The header row is the first one with a "NOMBRE" column
 * (it can be below a title); without one, columns are name, delegation, ranking.
 * With an IND column, only rows with an X there play individual; DB and DX give the doubles
 * and mixed doubles labels, TEAM the team code. A row with none of them is skipped. Row
 * numbers in messages are the sheet's.
 */
export function readPlayerRows(rows: string[][]): PlayerRowsResult {
  const headerIndex = rows.findIndex((row) => row.some((cell) => columnOf(cell) === 'name'));
  const columns: Partial<Record<Column, number>> = {};
  // Columns of the categories signed up for (X under SUB 15, U19…).
  const signUpColumns: { index: number; category: string }[] = [];
  if (headerIndex === -1) {
    columns.name = 0;
    columns.delegation = 1;
    columns.ranking = 2;
  } else {
    let fullName: number | undefined;
    rows[headerIndex]?.forEach((cell, index) => {
      const column = columnOf(cell);
      if (column && columns[column] === undefined) columns[column] = index;
      if (fullName === undefined && FULL_NAME_HEADERS.has(key(cell))) fullName = index;
      if (SIGN_UP_HEADERS.has(key(cell))) {
        signUpColumns.push({ index, category: categoryName(cell) ?? cell });
      }
    });
    if (fullName !== undefined) columns.name = fullName;
  }
  // Without an IND column (a plain list), everyone plays individual; but when the list has
  // category columns, only who has a category (signed up for one, or a CATEG).
  const hasIndividual = columns.individual !== undefined;
  const byCategoryColumns = !hasIndividual && signUpColumns.length > 0;

  const players: NewPlayer[] = [];
  const errors: string[] = [];
  const bibs = new Map<number, string>();
  let skipped = 0;

  rows.forEach((row, index) => {
    if (index <= headerIndex) return;
    const cell = (column: Column) => {
      const at = columns[column];
      return at === undefined ? '' : (row[at] ?? '').trim();
    };
    if (row.every((value) => value.trim() === '')) return;
    // Categories signed up for (an X, or their name); the own one (CATEG) goes first.
    const signedUp = signUpColumns
      .filter(({ index: at }) => signedUpIn(row[at] ?? ''))
      .map(({ category }) => category);
    const doubles = pairLabelOf(cell('doubles'));
    const mixed = pairLabelOf(cell('mixed'));
    const team = teamLabelOf(cell('team'));
    const name = cell('name');
    const signsUp = signedUp.length > 0 || doubles !== null || mixed !== null || team !== null;
    // Not a player: a numbered row still empty, or the legend at the bottom (BYE…).
    if ((name === '' && !signsUp) || key(name) === 'bye') return;
    const individual = byCategoryColumns
      ? signedUp.length > 0 || cell('category') !== ''
      : !hasIndividual || marked(cell('individual'));
    if (!individual && doubles === null && mixed === null && team === null) {
      skipped++;
      return;
    }
    const where = `Fila ${String(index + 1)}`;

    if (name === '') {
      errors.push(`${where}: falta el nombre.`);
      return;
    }
    const bibText = cell('bib');
    let bib: number | undefined;
    if (bibText !== '') {
      bib = Number(bibText);
      if (!Number.isInteger(bib) || bib < 1) {
        errors.push(`${where}: el número «${bibText}» no es un entero mayor que 0.`);
        return;
      }
      const owner = bibs.get(bib);
      if (owner) {
        errors.push(`${where}: el número ${String(bib)} ya es de ${owner} en el archivo.`);
        return;
      }
      bibs.set(bib, name);
    }
    const rankingText = cell('ranking');
    if (rankingText !== '' && !/^\d+$/.test(rankingText)) {
      errors.push(`${where}: el ranking «${rankingText}» no es un número.`);
      return;
    }
    const gender = genderOf(cell('gender'));
    if (gender === 'invalid') {
      errors.push(`${where}: el género «${cell('gender')}» debe ser F o M.`);
      return;
    }

    // The own category: CATEG, or the first signed up for.
    const category = categoryName(cell('category')) ?? signedUp.at(0) ?? null;
    // The code is the league's short name: also used as the name when the league is empty.
    const delegation = cell('delegation') || cell('code');
    players.push({
      name,
      delegation,
      delegationCode: codeOf(cell('code'), delegation),
      ranking: rankingText === '' ? null : Number(rankingText),
      ...(bib === undefined ? {} : { bib }),
      gender,
      category,
      ...(signedUp.length === 0
        ? {}
        : { categories: [...new Set([...(category === null ? [] : [category]), ...signedUp])] }),
      modalities: { individual, doubles, mixed, team },
    });
  });
  return { players, errors, skipped };
}
/** A pasted text list as rows (one per line; cells split by comma, semicolon or tab). */
export function textToRows(text: string): string[][] {
  return text.split(/\r?\n/).map((line) => line.split(/[,;\t]/).map((cell) => cell.trim()));
}

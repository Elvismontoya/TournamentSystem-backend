// The catalogs (sports, formats, modalities, categories): tables seeded by the migrations that
// don't change while the server runs, so they are read once on start and looked up here. The
// API names them ("Tenis de mesa", "Sub 13"); the tables keep their ids.

import type { Sql } from './database.ts';

export interface CatalogEntry {
  id: number;
  name: string;
  /** False: shown as coming soon, but can't be chosen yet. */
  available: boolean;
}

export interface CategoryEntry extends CatalogEntry {
  sportId: number;
}

interface Catalogs {
  sports: CatalogEntry[];
  formats: CatalogEntry[];
  modalities: CatalogEntry[];
  categories: CategoryEntry[];
}

let catalogs: Catalogs | null = null;

/** Reads the catalogs (on start, once the migrations ran). */
export async function loadCatalogs(sql: Sql): Promise<void> {
  const entries = (table: string, extra = '') =>
    sql.query<CatalogEntry & { sportId?: number }>(
      `SELECT id, nombre AS name, ${extra} disponible AS available FROM ${table} ORDER BY id`,
    );
  // One after another: a transaction is a single connection, which runs one query at a time.
  const sports = await entries('deportes');
  const formats = await entries('formatos');
  const modalities = await entries('modalidades');
  const categories = await sql.query<CategoryEntry>(
    'SELECT id, nombre AS name, deporte_id AS "sportId", true AS available FROM categorias ORDER BY deporte_id, orden',
  );
  catalogs = { sports, formats, modalities, categories };
}

function all(): Catalogs {
  if (!catalogs) throw new Error('Los catálogos no se han cargado (loadCatalogs).');
  return catalogs;
}

const byName = <T extends CatalogEntry>(entries: T[], name: string) =>
  entries.find((entry) => entry.name === name);

const nameOf = (entries: CatalogEntry[], id: number, what: string): string => {
  const entry = entries.find((candidate) => candidate.id === id);
  if (!entry) throw new Error(`No existe ${what} con id ${String(id)} en el catálogo.`);
  return entry.name;
};

export const findSport = (name: string) => byName(all().sports, name);
export const findFormat = (name: string) => byName(all().formats, name);
export const findModality = (name: string) => byName(all().modalities, name);
/** A category of a sport, by its name. */
export const findCategory = (sportId: number, name: string) =>
  all().categories.find((entry) => entry.sportId === sportId && entry.name === name);

export const sportName = (id: number) => nameOf(all().sports, id, 'deporte');
export const formatName = (id: number) => nameOf(all().formats, id, 'formato');
export const modalityName = (id: number) => nameOf(all().modalities, id, 'modalidad');
export const categoryName = (id: number) => nameOf(all().categories, id, 'categoría');

/** The categories of a sport, in their order (Sub 11 … Mayores). */
export const categoriesOfSport = (sportId: number): CategoryEntry[] =>
  all().categories.filter((entry) => entry.sportId === sportId);

/** An id that must exist: what the services already checked. */
export function requireId(entry: CatalogEntry | undefined, what: string, name: string): number {
  if (!entry) throw new Error(`«${name}» no es ${what} del catálogo.`);
  return entry.id;
}

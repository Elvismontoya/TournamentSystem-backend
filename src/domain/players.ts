// Players and registration rules: ranking order, free registration numbers (Nr.),
// modalities and doubles/team codes. Pure functions: no UI, no database, no HTTP.

export type Gender = 'F' | 'M';

/**
 * What each player plays. Doubles, mixed doubles and teams hold a code shared by the
 * partners/teammates ("DF1", "DX2", "201"), as in the federation's spreadsheets; null = doesn't
 * play it.
 */
export interface PlayerModalities {
  individual: boolean;
  /** Doubles (men's or women's) pair code. */
  doubles: string | null;
  /** Mixed doubles pair code. */
  mixed: string | null;
  /** Team code. */
  team: string | null;
}

export interface Player {
  id: string;
  name: string;
  /** Registration number ("Nr."), fixed for the whole tournament. */
  bib: number;
  /** Delegation, league, club or team the player represents. */
  delegation: string;
  /**
   * Short code of the delegation ("ANT" for ANTIOQUIA), as in the federation's lists: the same
   * for everyone of that delegation in the tournament. Null if not given.
   */
  delegationCode: string | null;
  ranking: number | null;
  gender: Gender | null;
  /** Own age category ("Sub 13", "Mayores"…), or null if not given. */
  category: string | null;
  /**
   * Every category the player plays in (their own and the older ones they sign up for, the
   * X under SUB 15, Sub 19… in the federation's lists). Left out: only their own.
   */
  categories?: string[];
  modalities: PlayerModalities;
}

/** The categories a player plays in: the ones signed up for, or just their own. */
export function categoriesOf(player: Pick<Player, 'category' | 'categories'>): string[] {
  if (player.categories && player.categories.length > 0) return player.categories;
  return player.category === null ? [] : [player.category];
}

/**
 * The categories after changing the own one: the old own category is swapped for the new one
 * (the other categories signed up for stay).
 */
export function withOwnCategory(
  player: Pick<Player, 'category' | 'categories'>,
  category: string | null,
): string[] {
  const others = categoriesOf(player).filter((name) => name !== player.category);
  return [...new Set([...(category === null ? [] : [category]), ...others])];
}

/** Only individual play (the default for players added by hand). */
export const INDIVIDUAL_ONLY: PlayerModalities = {
  individual: true,
  doubles: null,
  mixed: null,
  team: null,
};

/** Players who play the individual event (the only one the draw handles for now). */
export function individualPlayers(players: Player[]): Player[] {
  return players.filter((player) => player.modalities.individual);
}

/** Highest ranking first; players without ranking go last (keeping their order). */
export function sortByRanking(players: Player[]): Player[] {
  return players.toSorted((a, b) => (b.ranking ?? -1) - (a.ranking ?? -1));
}

/** Written as a delegation, but meaning "none": these players never clash with anyone. */
const NO_DELEGATION = new Set([
  '',
  '-',
  'independiente',
  'independientes',
  'sin delegacion',
  'sin club',
  'ninguna',
  'ninguno',
  'libre',
  'n/a',
]);

/**
 * Delegation used to compare players: case, accents and extra spaces don't matter, and ""
 * means none (no delegation, "Independiente", "Sin delegación"…), which never clashes.
 */
export function delegationKey(player: Player): string {
  const key = player.delegation
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('es')
    .replace(/\s+/g, ' ')
    .trim();
  return NO_DELEGATION.has(key) ? '' : key;
}

/** Two players of the same (real) delegation. */
export function sameDelegation(a: Player, b: Player): boolean {
  const key = delegationKey(a);
  return key !== '' && key === delegationKey(b);
}

/**
 * Nr. for a new player: the one after the highest in use (players and `taken`), so new
 * players follow on in order and gaps left by removed players aren't reused.
 */
export function nextFreeBib(players: Player[], taken: number[] = []): number {
  return Math.max(0, ...players.map((player) => player.bib), ...taken) + 1;
}

/** Longest delegation code. */
export const MAX_CODE_LENGTH = 10;

/** A delegation code as stored: trimmed and uppercase; null when empty. */
export function delegationCodeOf(text: string | null | undefined): string | null {
  const code = (text ?? '').trim().toLocaleUpperCase('es');
  return code === '' ? null : code;
}

/** Delegation name compared ignoring case, accents and extra spaces. */
export function nameKey(text: string): string {
  return text
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLocaleLowerCase('es')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Why a delegation and its code don't match the players already registered: a code belongs
 * to one delegation, and a delegation has one code. Null when they match (or there's no code).
 */
export function delegationCodeConflict(
  players: Pick<Player, 'delegation' | 'delegationCode'>[],
  delegation: string,
  code: string | null,
): string | null {
  const name = nameKey(delegation);
  for (const other of players) {
    if (other.delegationCode === null) continue;
    const sameName = nameKey(other.delegation) === name;
    if (code !== null && other.delegationCode === code && !sameName) {
      return `el código ${code} ya es de ${other.delegation}`;
    }
    if (sameName && code !== null && other.delegationCode !== code) {
      return `${other.delegation} ya tiene el código ${other.delegationCode}`;
    }
  }
  return null;
}

/** A player to register: the Nr. is optional (the next free one is used). */
export interface NewPlayer {
  name: string;
  delegation: string;
  /** Left out or null: no code. */
  delegationCode?: string | null;
  ranking: number | null;
  bib?: number;
  gender?: Gender | null;
  category?: string | null;
  /** Every category played (own included). Left out: only the own one. */
  categories?: string[];
  /** Left out: individual only. */
  modalities?: PlayerModalities;
}

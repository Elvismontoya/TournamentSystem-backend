// Players and registration rules: ranking order, free registration numbers (Nr.),
// modalities and doubles/team codes, and the pairs of doubles (who plays a competition is a
// participant: a player or a pair). Pure functions: no UI, no database, no HTTP.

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
  /** Own age category ("U13", "Mayores"…), or null if not given. */
  category: string | null;
  /**
   * Every category the player plays in Individual: usually their own and the older ones they
   * sign up for; it may leave the own one out (they only play up). Left out: only their own.
   */
  categories?: string[];
  modalities: PlayerModalities;
  /**
   * Identity document (see documentOf), unique in the tournament: an import finds the player
   * already registered by it. Only the organizer sees it. Left out or null: none given.
   */
  document?: string | null;
}

/** Longest identity document (once written as documentOf keeps it). */
export const MAX_DOCUMENT_LENGTH = 30;
const DOCUMENT_PATTERN = new RegExp(`^[A-Z0-9]{1,${String(MAX_DOCUMENT_LENGTH)}}$`);

/**
 * A document as kept: without spaces, dots nor dashes, in capitals ("1.023.456-7" →
 * "10234567"); null when empty. Throws a message (Spanish) when it isn't one.
 */
export function documentOf(value: string | null | undefined): string | null {
  const text = (value ?? '').replaceAll(/[\s.\-_]/g, '').toUpperCase();
  if (text === '') return null;
  if (!DOCUMENT_PATTERN.test(text)) {
    throw new Error(
      `el documento «${value ?? ''}» no es válido (solo letras y números, hasta ${String(MAX_DOCUMENT_LENGTH)})`,
    );
  }
  return text;
}

/** Modalities played in pairs. */
export const PAIR_MODALITIES = ['Dobles', 'Dobles mixtos'] as const;
export type PairModality = (typeof PAIR_MODALITIES)[number];

/**
 * Two players of the tournament who play together in doubles or mixed doubles. They play one
 * category: the older of the two players' own ones.
 */
export interface Pair {
  id: string;
  modality: PairModality;
  category: string;
  /** Its label in the federation's list ("DM1", "DX2"); null when made by hand. */
  label: string | null;
  members: [Player, Player];
}

/** The team modality. */
export const TEAM_MODALITY = 'Equipos';

/**
 * Players of a delegation who play the team event together (2 to 4, as the system allows), in
 * one category: the older of its players' own ones. Men's and women's teams are apart.
 */
export interface Team {
  id: string;
  modality: typeof TEAM_MODALITY;
  category: string;
  /** Its code in the federation's list (column TEAM, "102"); null when made by hand. */
  label: string | null;
  /** "ANTIOQUIA", or "ANTIOQUIA 2" when the delegation has more than one in its competition. */
  name: string;
  members: Player[];
}

/**
 * Who plays a competition: a player (Individual), a pair (Dobles, Dobles mixtos) or a team
 * (Equipos). The draw, the group tables and the bracket work on participants.
 */
export type Participant = Player | Pair | Team;

export function isPair(participant: Participant): participant is Pair {
  return 'members' in participant && participant.modality !== TEAM_MODALITY;
}

export function isTeam(participant: Participant): participant is Team {
  return 'members' in participant && participant.modality === TEAM_MODALITY;
}

/** The players of a participant: the player, or the pair's two, or the team's. */
export function playersOf(participant: Participant): Player[] {
  return 'members' in participant ? participant.members : [participant];
}

/** Players of a team whose rankings make the team's (3; 2 in the Corbillon system). */
export const TEAM_RANKED_PLAYERS = 3;

/**
 * Ranking used to seed and order: the player's, the sum of the pair's two, or the sum of the
 * team's best `teamRanked` (null only when none has one).
 */
export function rankingOf(
  participant: Participant,
  teamRanked: number = TEAM_RANKED_PLAYERS,
): number | null {
  const rankings = playersOf(participant)
    .map((player) => player.ranking)
    .filter((ranking): ranking is number => ranking !== null)
    .sort((a, b) => b - a);
  const counted = isTeam(participant) ? rankings.slice(0, teamRanked) : rankings;
  return counted.length === 0 ? null : counted.reduce((total, ranking) => total + ranking, 0);
}

/** "Ana Pérez", "Ana Pérez / Eva Gil" for a pair, or the team's name. */
export function participantName(participant: Participant): string {
  if (isTeam(participant)) return participant.name;
  return playersOf(participant)
    .map((player) => player.name)
    .join(' / ');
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

/**
 * Highest ranking first; those without ranking go last (keeping their order). `teamRanked`:
 * see rankingOf.
 */
export function sortByRanking<T extends Participant>(
  participants: T[],
  teamRanked: number = TEAM_RANKED_PLAYERS,
): T[] {
  return participants.toSorted(
    (a, b) => (rankingOf(b, teamRanked) ?? -1) - (rankingOf(a, teamRanked) ?? -1),
  );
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

/**
 * The (real) delegations a participant represents, each once, as written on its first player:
 * one for a player, one or two for a pair (two players of different leagues), usually one for
 * a team.
 */
export function delegationsOf(participant: Participant): { key: string; name: string }[] {
  return delegationsOfPlayers(playersOf(participant));
}

/** The (real) delegations of some players, each once, as written on the first of them. */
export function delegationsOfPlayers(players: Player[]): { key: string; name: string }[] {
  const seen = new Map<string, string>();
  for (const player of players) {
    const key = delegationKey(player);
    if (key !== '' && !seen.has(key)) seen.set(key, player.delegation.trim());
  }
  return [...seen].map(([key, name]) => ({ key, name }));
}

/** Two participants share a (real) delegation: a pair clashes through either of its players. */
export function sameDelegation(a: Participant, b: Participant): boolean {
  const keys = new Set(delegationsOf(b).map(({ key }) => key));
  return delegationsOf(a).some(({ key }) => keys.has(key));
}

/**
 * Nr. for a new player: the one after the highest in use (players and `taken`), so new
 * players follow on in order and gaps left by removed players aren't reused.
 */
export function nextFreeBib(players: Player[], taken: number[] = []): number {
  return Math.max(0, ...players.map((player) => player.bib), ...taken) + 1;
}

/** Longest delegation code. */
export const MAX_CODE_LENGTH = 20;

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
  /** Identity document, as written (documentOf keeps it). Left out: none (or unchanged). */
  document?: string | null;
}

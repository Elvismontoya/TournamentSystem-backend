// League names as clubs write them: "El Carmen de Viboral", "Carmen de viboral", "CARMEN",
// "Club tenis de mesa El Retiro"… Two names that look alike are only suggested as the same
// league (the organizer decides): the words that say nothing (articles, "club", "tenis de
// mesa") are left out, and one name's words must all be in the other's ("Carmen" is in "El
// Carmen de Viboral"), a word also matching its start ("Sord" in "Sordos"). Pure functions.

import { nameKey } from './players.ts';

/** Words that don't tell one league from another. */
const FILLER = new Set([
  'el',
  'la',
  'los',
  'las',
  'de',
  'del',
  'y',
  'club',
  'tenis',
  'mesa',
  'tt',
  'ctm',
  'liga',
]);

/** Shortest word that matches another by its start ("sord" in "sordos"). */
const MIN_PREFIX = 4;

/** The words that tell the league: "El Carmen de Viboral" → ["carmen", "viboral"]. */
export function leagueWords(name: string): string[] {
  return nameKey(name)
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 1 && !FILLER.has(word))
    .map((word) => (word.length > MIN_PREFIX && word.endsWith('s') ? word.slice(0, -1) : word));
}

const sameWord = (a: string, b: string) =>
  a === b || (Math.min(a.length, b.length) >= MIN_PREFIX && (a.startsWith(b) || b.startsWith(a)));

/**
 * Two league names that may be the same league: every word of the shorter one is in the
 * other ("Retiro" and "Club de tenis de mesa El Retiro"; "Indere, La Estrella" and "Indere la
 * estrella"). A name without words of its own ("Club") looks like none.
 */
export function leaguesLookAlike(a: string, b: string): boolean {
  const first = leagueWords(a);
  const second = leagueWords(b);
  if (first.length === 0 || second.length === 0) return false;
  const [shorter, longer] = first.length <= second.length ? [first, second] : [second, first];
  return shorter.every((word) => longer.some((other) => sameWord(word, other)));
}

/** Sorts names so the ones alike end up together ("carmen", "carmen viboral"…). */
export function leagueSortKey(name: string): string {
  return `${leagueWords(name).join(' ')}|${nameKey(name)}`;
}

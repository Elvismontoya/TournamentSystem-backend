// Pairs of doubles and mixed doubles: who can play together. Pure functions: no UI, no
// database, no HTTP.

import type { PairModality, Player } from './players.ts';

/** What the pairing rules need of a player. */
type PairPlayer = Pick<Player, 'name' | 'gender'>;

/**
 * Why two players can't be a pair of the modality, or null when they can: doubles are two
 * men or two women; mixed doubles, a man and a woman. Both need a gender.
 */
export function pairGenderProblem(
  modality: PairModality,
  a: PairPlayer,
  b: PairPlayer,
): string | null {
  const missing = [a, b].find((player) => player.gender === null);
  if (missing) return `falta el género (F o M) de ${missing.name}`;
  if (modality === 'Dobles mixtos') {
    return a.gender === b.gender ? 'en dobles mixtos juegan un hombre y una mujer' : null;
  }
  return a.gender === b.gender
    ? null
    : 'en dobles juegan dos hombres o dos mujeres (un hombre y una mujer juegan dobles mixtos)';
}

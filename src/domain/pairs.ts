// Pairs of doubles and mixed doubles: who can play together, and the pairs a federation's list
// forms by itself. In those lists each player of a pair has the same label in DB (doubles: "DM1"
// men, "DF1" women) or DX (mixed: "DX1"), counted per delegation and category: two players of
// the same delegation, category and label are a pair. Pairs of two delegations, or of two
// categories, are made by hand. Pure functions: no UI, no database, no HTTP.

import { nameKey, type Gender, type PairModality, type Player } from './players.ts';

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

/** A label as stored: trimmed, uppercase and without spaces ("dm 1" → "DM1"); null if empty. */
export function pairLabelOf(text: string | null | undefined): string | null {
  const label = (text ?? '').replace(/\s+/g, '').toLocaleUpperCase('es');
  return label === '' ? null : label;
}

/** The gender a doubles label asks for: "DM…" men, "DF…" women; null when it doesn't say. */
function labelGender(label: string): Gender | null {
  if (label.startsWith('DM')) return 'M';
  if (label.startsWith('DF')) return 'F';
  return null;
}

/** A player of the list with a label (`item` is whatever the caller needs back). */
export interface LabeledPlayer<T> {
  item: T;
  name: string;
  delegation: string;
  gender: Gender | null;
  /** Own category (the one of the list). */
  category: string;
  label: string;
}

/** A pair formed by its label. */
export interface LabeledPair<T> {
  category: string;
  label: string;
  members: [T, T];
}

/**
 * The pairs of a modality that the labels form: two players of the same delegation, own
 * category and label. Anything else is told in `warnings` (it never blocks an import): a label
 * with one player (and, if there is one, the same label of the delegation in another category,
 * which could be the partner), three or more players with one label, two players who can't
 * play together, or a doubles label of the other gender ("DF1" for two men: formed anyway).
 */
export function pairsFromLabels<T>(
  modality: PairModality,
  players: LabeledPlayer<T>[],
): { pairs: LabeledPair<T>[]; warnings: string[] } {
  const groups = new Map<string, LabeledPlayer<T>[]>();
  for (const player of players) {
    const key = `${nameKey(player.delegation)}|${player.category}|${player.label}`;
    groups.set(key, [...(groups.get(key) ?? []), player]);
  }
  const pairs: LabeledPair<T>[] = [];
  const warnings: string[] = [];
  const alone = [...groups.values()].filter((group) => group.length === 1).flat();
  for (const group of groups.values()) {
    const first = group.at(0);
    const second = group.at(1);
    if (!first) continue;
    const where = `${first.label} de ${first.delegation || 'sin delegación'} (${first.category})`;
    if (!second) {
      // The same label of the delegation alone in another category: maybe the partner.
      const other = alone.find(
        (candidate) =>
          candidate !== first &&
          candidate.label === first.label &&
          nameKey(candidate.delegation) === nameKey(first.delegation),
      );
      warnings.push(
        `${where}: ${first.name} no tiene pareja en su categoría.` +
          (other
            ? ` Hay otro ${first.label} de ${first.delegation} en ${other.category} (${other.name}): si juegan juntos, arma la pareja a mano.`
            : ''),
      );
      continue;
    }
    if (group.length > 2) {
      warnings.push(
        `${where}: ${String(group.length)} jugadores con la misma etiqueta (${group.map((player) => player.name).join(', ')}); arma las parejas a mano.`,
      );
      continue;
    }
    const problem = pairGenderProblem(modality, first, second);
    if (problem) {
      warnings.push(`${where}: ${problem}; no se forma la pareja.`);
      continue;
    }
    const asked = modality === 'Dobles' ? labelGender(first.label) : null;
    if (asked !== null && asked !== first.gender) {
      warnings.push(
        `${where}: la etiqueta es de dobles ${asked === 'M' ? 'masculino' : 'femenino'}, pero ${first.name} y ${second.name} son ${first.gender === 'M' ? 'hombres' : 'mujeres'}; se forma la pareja igual.`,
      );
    }
    pairs.push({
      category: first.category,
      label: first.label,
      members: [first.item, second.item],
    });
  }
  return { pairs, warnings };
}

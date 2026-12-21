// The broadcast overlay's design, chosen by the tournament's organizer (or its broadcasters):
// where the scoreboard sits on the video, how big, its two colours and what it shows. One for
// the whole tournament (every table's overlay). Without one saved, the default (teal, lower
// left, everything shown).
import { HttpError } from '../httpError.ts';

export const OVERLAY_CORNERS = ['bottom-left', 'bottom-right', 'top-left', 'top-right'] as const;
export type OverlayCorner = (typeof OVERLAY_CORNERS)[number];

export const OVERLAY_SIZES = ['small', 'medium', 'large'] as const;
export type OverlaySize = (typeof OVERLAY_SIZES)[number];

export const OVERLAY_SHAPES = ['rounded', 'square'] as const;
export type OverlayShape = (typeof OVERLAY_SHAPES)[number];

export const OVERLAY_FONTS = ['sans', 'condensed'] as const;
export type OverlayFont = (typeof OVERLAY_FONTS)[number];

export const OVERLAY_MARGINS = ['small', 'medium', 'large'] as const;
export type OverlayMargin = (typeof OVERLAY_MARGINS)[number];

export const OVERLAY_BACKGROUNDS = ['solid', 'translucent'] as const;
export type OverlayBackground = (typeof OVERLAY_BACKGROUNDS)[number];

export interface OverlayDesign {
  corner: OverlayCorner;
  size: OverlaySize;
  /** The rows' colour (#rrggbb). */
  base: string;
  /** The tab's and the points' colour (#rrggbb). */
  accent: string;
  /** The tab on top: set point, match point, final… (else the phase). */
  showMoment: boolean;
  /** Each side's delegation next to its name. */
  showDelegations: boolean;
  /** The cards given (on the rows, and the notice when one is given). */
  showCards: boolean;
  /** Once the match is over, every set's score. */
  showSetScores: boolean;
  /** Rounded corners, or square ones. */
  shape: OverlayShape;
  /** The names' letters: the regular ones, or condensed (the posters'). */
  nameFont: OverlayFont;
  /** The names in capitals. */
  uppercase: boolean;
  /** How far from the video's edges. */
  margin: OverlayMargin;
  /** The rows' background: solid, or letting the video show through a little. */
  background: OverlayBackground;
  /** The ball before the name of who serves. */
  showServe: boolean;
  /** The accent bar on the strip's outer edge. */
  showAccentBar: boolean;
}

export const DEFAULT_OVERLAY: OverlayDesign = {
  corner: 'bottom-left',
  size: 'medium',
  base: '#0b4a4f',
  accent: '#1f8d82',
  showMoment: true,
  showDelegations: true,
  showCards: true,
  showSetScores: true,
  shape: 'rounded',
  nameFont: 'sans',
  uppercase: true,
  margin: 'medium',
  background: 'solid',
  showServe: true,
  showAccentBar: true,
};

const HEX = /^#[0-9a-f]{6}$/;

/** A colour as #rrggbb (lower case), or a 400. */
export function overlayColour(value: string, field: string): string {
  const colour = value.trim().toLowerCase();
  if (!HEX.test(colour)) {
    throw new HttpError(400, `«${field}» debe ser un color como #1f8d82.`);
  }
  return colour;
}

/** One of `options` (the field's allowed values), or a 400. */
export function overlayOption<T extends string>(
  value: string,
  options: readonly T[],
  field: string,
): T {
  const found = options.find((item) => item === value);
  if (!found) throw new HttpError(400, `«${field}» debe ser ${options.join(', ')}.`);
  return found;
}

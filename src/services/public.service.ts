// The public pages (for players and spectators, without logging in): the list of every public
// tournament, with a search, and each tournament's page (its QR goes straight there). The
// organizer makes, renews or takes away a tournament's link: with one it is public (listed,
// and readable by its code); without, it isn't. A page shows the tournament as it is
// (competitions, groups, brackets, results, program) and the tables' live scoreboards; nothing
// only the organizer sees goes out: no documents, no owner.

import { randomBytes } from 'node:crypto';
import * as catalog from '../db/catalog.ts';
import { HttpError } from '../httpError.ts';
import * as repo from '../repositories/public.repository.ts';
import { findTournament, preloadTournament } from '../repositories/tournament.repository.ts';
import { publicBoardsOf, type BoardView } from './live.service.ts';
import { tournamentView, type TournamentView } from './tournament.view.ts';

/** The tournament's public link: its code, or null (not public). */
export interface PublicLink {
  code: string | null;
}

export async function publicLink(slug: string): Promise<PublicLink> {
  return { code: await repo.publicCodeOf(slug) };
}

/** A new public link: the old one (and its printed QR) stops working. */
export async function renewPublicLink(slug: string): Promise<PublicLink> {
  const code = randomBytes(12).toString('base64url');
  await repo.setPublicCode(slug, code);
  return { code };
}

/** The tournament stops being public: its link stops working. */
export async function removePublicLink(slug: string): Promise<PublicLink> {
  await repo.setPublicCode(slug, null);
  return { code: null };
}

/** A public tournament in the list of every public tournament. */
export interface PublicListing {
  code: string;
  name: string;
  /** "Tenis de mesa"…: the list is for every sport. */
  sport: string;
  startDate: string | null;
  endDate: string | null;
  location: string;
  modalities: string[];
  /** Its categories, each once, in order. */
  categories: string[];
  registered: number;
  finished: boolean;
  /** Tables with a match on air. */
  onAir: number;
}

/** Every public tournament, the newest first (the search is done on the page). */
export async function publicTournaments(): Promise<PublicListing[]> {
  const rows = await repo.publicTournaments();
  return rows.map(({ sportId, modalityIds, categoryIds, ...row }) => ({
    ...row,
    sport: catalog.sportName(sportId),
    modalities: modalityIds.map(catalog.modalityName),
    categories: [...new Set(categoryIds.map(catalog.categoryName))],
  }));
}

const GONE =
  'Este enlace del torneo no existe o ya no está activo: pide el nuevo a la organización.';

/** What only the organizer sees: never in the public page. */
const PRIVATE_FIELDS = new Set(['document', 'ownerId']);

/** The tournament as the public page shows it. */
export type PublicTournament = Omit<TournamentView, 'ownerId'>;

async function slugOf(code: string): Promise<string> {
  const slug = await repo.slugByPublicCode(code);
  if (slug === null) throw new HttpError(404, GONE);
  return slug;
}

/** The tournament of a public link, without what only the organizer sees. */
export async function publicTournament(code: string): Promise<PublicTournament> {
  const slug = await slugOf(code);
  await preloadTournament(slug, false);
  const tournament = findTournament(slug);
  if (!tournament) throw new HttpError(404, GONE);
  // Players are inside groups, brackets, pairs and teams too: the private fields go
  // wherever they are. A card's reason (the umpire's note) stays with the organizer: the
  // public page shows the card alone.
  const json = JSON.stringify(tournamentView(tournament), (key, value: unknown) => {
    if (key === 'reason') return null;
    return PRIVATE_FIELDS.has(key) ? undefined : value;
  });
  return JSON.parse(json) as PublicTournament;
}

/** The live scoreboards of the tournament of a public link. */
export async function publicBoards(code: string): Promise<BoardView[]> {
  return publicBoardsOf(await slugOf(code));
}

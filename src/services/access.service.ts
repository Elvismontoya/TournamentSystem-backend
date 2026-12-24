// What an account may change, by its role (models/user.ts): a tournament whose owner has no
// active subscription is read only, for its owner, its broadcasters and its referees alike (its
// public page stays). The superuser can change any.

import { HttpError } from '../httpError.ts';
import { canOrganize, type User } from '../models/user.ts';
import { ownerCanEdit } from '../repositories/subscription.repository.ts';

/** Error code of an account that needs a subscription to create tournaments. */
export const NO_SUBSCRIPTION = 'sin-suscripcion';
/** Error code of a change to a tournament whose owner's subscription ended (read only). */
export const READ_ONLY = 'solo-lectura';
/** Error code of an account whose email isn't confirmed yet, creating a tournament. */
export const UNCONFIRMED_EMAIL = 'correo-sin-confirmar';

export const NEEDS_SUBSCRIPTION = 'Para crear torneos necesitas una suscripción activa.';
export const NEEDS_CONFIRMED_EMAIL =
  'Para crear torneos confirma tu correo: abre el enlace que te enviamos o pide otro desde tu perfil.';
const READ_ONLY_MESSAGE =
  'La suscripción del organizador no está activa: el torneo quedó en solo lectura.';

/** Whether the tournament of `ownerId` can be changed by `user` (null: a referee's link). */
export async function tournamentEditable(ownerId: string, user: User | null): Promise<boolean> {
  if (user?.superuser) return true;
  if (user?.id === ownerId) return canOrganize(user);
  return ownerCanEdit(ownerId);
}

/** Throws a 403 if the tournament of `ownerId` is read only for `user`. */
export async function checkEditable(ownerId: string, user: User | null): Promise<void> {
  if (!(await tournamentEditable(ownerId, user))) {
    throw new HttpError(403, READ_ONLY_MESSAGE, undefined, READ_ONLY);
  }
}

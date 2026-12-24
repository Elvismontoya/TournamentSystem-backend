// The superuser's panel: the platform's accounts and tournaments, and each account's
// subscription, activated or ended by hand (until the payment gateway does it). Who is the
// superuser is set only in the database, never here.

import { HttpError } from '../httpError.ts';
import {
  roleOf,
  type Role,
  type Subscription,
  type SubscriptionPlan,
  type User,
} from '../models/user.ts';
import { deleteAccountTokensOf } from '../repositories/accountToken.repository.ts';
import * as repo from '../repositories/admin.repository.ts';
import { endSubscription, grantSubscription } from '../repositories/subscription.repository.ts';

/** Rows in each page of the panel's lists. */
export const PAGE_SIZE = 50;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const NO_ACCOUNT = 'Cuenta no encontrada.';

/** An account as the panel shows it. */
export interface AdminAccount {
  id: string;
  name: string;
  email: string;
  verified: boolean;
  created: string;
  role: Role;
  subscription: Subscription | null;
  tournaments: number;
  broadcasts: number;
}

const accountOf = ({ superuser, ...row }: repo.AccountRow): AdminAccount => ({
  ...row,
  role: roleOf({ superuser, subscription: row.subscription }),
});

export interface PageOf<T> {
  items: T[];
  total: number;
  /** 1 is the first. */
  page: number;
  pageSize: number;
}

const offsetOf = (page: number) => (Math.max(1, page) - 1) * PAGE_SIZE;

export async function summary(): Promise<repo.PlatformTotals> {
  return repo.platformTotals();
}

export async function accounts(
  search: string,
  role: Role | null,
  page: number,
): Promise<PageOf<AdminAccount>> {
  const found = await repo.listAccounts(search.trim(), role, offsetOf(page), PAGE_SIZE);
  return { items: found.items.map(accountOf), total: found.total, page, pageSize: PAGE_SIZE };
}

export async function tournaments(
  search: string,
  page: number,
): Promise<PageOf<repo.TournamentRow>> {
  const found = await repo.listAllTournaments(search.trim(), offsetOf(page), PAGE_SIZE);
  return { ...found, page, pageSize: PAGE_SIZE };
}

async function existing(id: string): Promise<repo.AccountRow> {
  const account = UUID.test(id) ? await repo.findAccount(id) : undefined;
  if (!account) throw new HttpError(404, NO_ACCOUNT);
  return account;
}

/**
 * Activates the account's subscription by hand (the superuser `by`): it becomes an organizer.
 * A monthly or annual one renewing an active one runs on from where that one ends.
 */
export async function activate(
  id: string,
  plan: SubscriptionPlan,
  by: User,
): Promise<AdminAccount> {
  await existing(id);
  await grantSubscription(id, plan, 'manual', by.id);
  return accountOf(await existing(id));
}

/**
 * Confirms the account's email by hand (its link didn't arrive): it can log in. Its role
 * doesn't change. The links sent to confirm it stop working.
 */
export async function confirm(id: string): Promise<AdminAccount> {
  await existing(id);
  if (!(await repo.confirmEmail(id))) {
    throw new HttpError(409, 'La cuenta ya tiene el correo confirmado.');
  }
  await deleteAccountTokensOf(id, 'verify');
  return accountOf(await existing(id));
}

/** Ends the account's subscription now: it goes back to «visor», its tournaments read only. */
export async function deactivate(id: string): Promise<AdminAccount> {
  await existing(id);
  if (!(await endSubscription(id))) {
    throw new HttpError(409, 'La cuenta no tiene una suscripción activa.');
  }
  return accountOf(await existing(id));
}

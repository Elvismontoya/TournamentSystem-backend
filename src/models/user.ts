// An account: created with the sign-up form (its email confirmed later, optionally) or from
// the fixed accounts (data/accounts.ts). Saved in the usuarios table.
//
// What an account can do is its role: every new account is a «visor» (it sees, and can run the
// broadcasts shared with it); with an active subscription it is an «organizador» (it creates
// and changes its tournaments); the «superusuario» (the platform's owner, set only in the
// database) does everything, and activates subscriptions by hand until the payment gateway.

/** A subscription's plan. «sin_vencimiento» never ends (the accounts that had tournaments). */
export type SubscriptionPlan = 'mensual' | 'anual' | 'sin_vencimiento';

/** The plans a subscription can be activated with (by the superuser, later the gateway). */
export const SUBSCRIPTION_PLANS: readonly SubscriptionPlan[] = [
  'mensual',
  'anual',
  'sin_vencimiento',
];

/** Where a subscription came from: given at the start, by the superuser, or paid. */
export type SubscriptionOrigin = 'inicial' | 'manual' | 'pasarela';

/** The account's active subscription. */
export interface Subscription {
  plan: SubscriptionPlan;
  /** ISO dates. `until` is null for a subscription that never ends. */
  since: string;
  until: string | null;
  origin: SubscriptionOrigin;
}

export type Role = 'visor' | 'organizador' | 'superusuario';

export interface User {
  id: string;
  name: string;
  /** Lower case, used to log in. */
  email: string;
  /** "salt:hash" (scrypt, hex). The password itself is never stored. */
  passwordHash: string;
  /** The email was confirmed (with the link sent to it): not needed to log in, but to create tournaments. */
  verified: boolean;
  /** The platform's owner (set only in the database). */
  superuser: boolean;
  /** The active subscription, read with the account (null: none, or it ended). */
  subscription: Subscription | null;
}

/** The account's role, from its superuser flag and its active subscription. */
export function roleOf(user: Pick<User, 'superuser' | 'subscription'>): Role {
  if (user.superuser) return 'superusuario';
  return user.subscription ? 'organizador' : 'visor';
}

/** Whether the account can create tournaments and change its own (organizer or superuser). */
export const canOrganize = (user: Pick<User, 'superuser' | 'subscription'>): boolean =>
  roleOf(user) !== 'visor';

/** What the API shows of an account (never the password's hash). */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
  /** The email was confirmed (needed to create tournaments). */
  verified: boolean;
  role: Role;
  subscription: Subscription | null;
}

export const publicUser = (user: User): PublicUser => ({
  id: user.id,
  name: user.name,
  email: user.email,
  verified: user.verified,
  role: roleOf(user),
  subscription: user.subscription,
});

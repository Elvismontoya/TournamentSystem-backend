// An organizer's account: created with the sign-up form (confirmed by email) or from the fixed
// accounts (data/accounts.ts). Saved in the usuarios table.

export interface User {
  id: string;
  name: string;
  /** Lower case, used to log in. */
  email: string;
  /** "salt:hash" (scrypt, hex). The password itself is never stored. */
  passwordHash: string;
  /** The email was confirmed (with the link sent to it): only then can the account log in. */
  verified: boolean;
}

/** What the API shows of an account (never the password's hash). */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
}

export const publicUser = ({ id, name, email }: User): PublicUser => ({ id, name, email });

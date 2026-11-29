// An organizer's account. There is no sign-up: the accounts are fixed (data/accounts.ts).
// With Sequelize it maps to a Usuario table.

export interface User {
  id: string;
  name: string;
  /** Lower case, used to log in. */
  email: string;
  /** "salt:hash" (scrypt, hex). The password itself is never stored. */
  passwordHash: string;
}

/** What the API shows of an account (never the password's hash). */
export interface PublicUser {
  id: string;
  name: string;
  email: string;
}

export const publicUser = ({ id, name, email }: User): PublicUser => ({ id, name, email });

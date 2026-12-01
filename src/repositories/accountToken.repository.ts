// The one-time links sent by email (confirm the email, choose a new password): in memory, and
// written to the database when there is one. Only the token's hash is kept.

import { persist } from '../db/persistence.ts';
import type { AccountToken } from '../db/store.ts';

const tokens = new Map<string, AccountToken>();

/** Replaces the links with the saved ones. */
export function replaceAccountTokens(saved: AccountToken[]): void {
  tokens.clear();
  for (const token of saved) tokens.set(token.tokenHash, token);
}

export function saveAccountToken(token: AccountToken): void {
  tokens.set(token.tokenHash, token);
  persist((store) => store.saveAccountToken(token));
}

export function findAccountToken(hash: string): AccountToken | undefined {
  return tokens.get(hash);
}

export function deleteAccountToken(hash: string): void {
  if (!tokens.delete(hash)) return;
  persist((store) => store.deleteAccountToken(hash));
}

/** Removes every link of one kind of an account (a new one replaces them). */
export function deleteAccountTokensOf(userId: string, kind: AccountToken['kind']): void {
  for (const token of [...tokens.values()]) {
    if (token.userId === userId && token.kind === kind) deleteAccountToken(token.tokenHash);
  }
}

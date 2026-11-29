// The organizers' accounts (no sign-up). They come from the ACCOUNTS environment variable, a
// JSON list: [{"name": "Ana", "email": "ana@club.com", "password": "…"}]. Without it, a demo
// account is used, only fit for development (its password is public, here).

export interface AccountSeed {
  name: string;
  email: string;
  password: string;
}

/** Demo account when ACCOUNTS is not set. */
export const DEMO_ACCOUNT: AccountSeed = {
  name: 'Organizador',
  email: 'organizador@torneos.test',
  password: 'torneos2026',
};

function isSeed(value: unknown): value is AccountSeed {
  if (typeof value !== 'object' || value === null) return false;
  const { name, email, password } = value as Record<string, unknown>;
  return (
    typeof name === 'string' &&
    typeof email === 'string' &&
    email.includes('@') &&
    typeof password === 'string' &&
    password.length >= 8
  );
}

/** The accounts to create, from ACCOUNTS (or the demo one). Invalid settings stop the server. */
export function accountSeeds(raw = process.env.ACCOUNTS): AccountSeed[] {
  if (raw === undefined || raw.trim() === '') {
    if (process.env.NODE_ENV === 'production') {
      throw new Error('Define ACCOUNTS (las cuentas de organizador) para producción.');
    }
    return [DEMO_ACCOUNT];
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error('ACCOUNTS no es JSON válido: [{"name", "email", "password"}].');
  }
  if (!Array.isArray(parsed) || parsed.length === 0 || !parsed.every(isSeed)) {
    throw new Error(
      'ACCOUNTS debe ser una lista de {"name", "email", "password"} (contraseña de 8 caracteres o más).',
    );
  }
  return parsed;
}

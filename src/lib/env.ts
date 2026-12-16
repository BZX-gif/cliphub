/**
 * Environment access. Everything here is server-only except the two
 * NEXT_PUBLIC_* values (which are safe to expose: the anon/publishable key can
 * only reach objects through short-lived signed URLs because the bucket has no
 * anon policies and every table has RLS with zero policies).
 */

function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new MissingConfigError(name);
  return value;
}

export class MissingConfigError extends Error {
  readonly variable: string;
  constructor(variable: string) {
    super(`Missing required environment variable: ${variable}`);
    this.name = 'MissingConfigError';
    this.variable = variable;
  }
}

export const serverEnv = {
  get supabaseUrl(): string {
    return (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\/+$/, '');
  },
  get serviceRoleKey(): string {
    return required('SUPABASE_SERVICE_ROLE_KEY');
  },
  get signingSecret(): string {
    return required('CLIPBRIDGE_SECRET');
  },
  get cleanupSecret(): string {
    return process.env.CLIPBRIDGE_CLEANUP_SECRET || '';
  },
  get appUrl(): string {
    return (process.env.CLIPBRIDGE_APP_URL || '').replace(/\/+$/, '');
  },
  get isConfigured(): boolean {
    return Boolean(
      (process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL) &&
        process.env.SUPABASE_SERVICE_ROLE_KEY &&
        process.env.CLIPBRIDGE_SECRET,
    );
  },
};

export function assertConfigured(): void {
  if (!serverEnv.supabaseUrl) throw new MissingConfigError('SUPABASE_URL');
  if (!process.env.SUPABASE_SERVICE_ROLE_KEY) throw new MissingConfigError('SUPABASE_SERVICE_ROLE_KEY');
  if (!process.env.CLIPBRIDGE_SECRET) throw new MissingConfigError('CLIPBRIDGE_SECRET');
}

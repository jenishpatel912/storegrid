import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

// Every setting the API reads from the environment, checked once at start-up.
// A missing or invalid value stops the app with a clear message instead of failing on a later request.
/** An Ed25519 private key as a JWK (from `pnpm auth:keys`): signs access tokens. */
const ed25519PrivateJwk = z
  .string()
  .transform((text, ctx) => {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Must be a JSON Web Key (JSON)' });
      return z.NEVER;
    }
  })
  .pipe(
    z.object({
      kty: z.literal('OKP'),
      crv: z.literal('Ed25519'),
      x: z.string().min(1),
      d: z.string().min(1),
    }),
  );

const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    // The API's own login (app_user), so Row-Level Security applies. Never the table owner.
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    AUTH_JWT_PRIVATE_KEY: ed25519PrivateJwk,
    // Written into each token header (kid), so keys can be rotated later without signing anyone out.
    AUTH_JWT_KEY_ID: z.string().regex(/^[\w.-]{1,64}$/),
    // Our own web apps (comma-separated), e.g. "https://storegrid.com,https://admin.storegrid.com".
    // Only these may call the endpoints that use the refresh cookie (CSRF protection).
    WEB_ORIGINS: z
      .string()
      .transform((list) =>
        list
          .split(',')
          .map((origin) => origin.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url().transform((url) => new URL(url).origin)).min(1)),
  })
  // The development key is in git, so anyone could sign tokens with it.
  .refine((env) => env.NODE_ENV !== 'production' || !env.AUTH_JWT_KEY_ID.startsWith('dev-only'), {
    path: ['AUTH_JWT_KEY_ID'],
    message: 'The development signing key must not be used in production (pnpm auth:keys)',
  });

export type Env = z.infer<typeof envSchema>;

export function parseEnv(source: NodeJS.ProcessEnv): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    // prettifyError names the variable and the problem, never the value (it may be a password).
    throw new Error(`Invalid environment variables:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

/**
 * Local development convenience: loads the repository's root `.env` if it exists.
 * Variables already set in the environment win, so real environments (CI, production) are unaffected.
 */
export function loadLocalEnvFile(): void {
  // src/config (or dist/config) -> apps/api -> repository root
  const file = resolve(import.meta.dirname, '../../../../.env');
  if (existsSync(file)) process.loadEnvFile(file);
}

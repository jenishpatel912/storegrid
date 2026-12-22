import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { z } from 'zod';

// Every setting the API reads from the environment, checked once at start-up.
// A missing or invalid value stops the app with a clear message instead of failing on a later request.
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  // The API's own login (app_user), so Row-Level Security applies. Never the table owner.
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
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

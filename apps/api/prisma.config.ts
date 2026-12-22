import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'prisma/config';

// Prisma CLI settings (migrate, generate, studio). The running API does not use this file.

// Local development: read the repository's root .env. Variables already set (CI) win.
const rootEnv = resolve(import.meta.dirname, '../../.env');
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: { path: 'prisma/migrations' },
  datasource: {
    // Migrations run as the table owner (app_owner). The API itself connects as app_user.
    url: process.env.DATABASE_URL_OWNER ?? '',
    // Only needed by "migrate dev" (development); "migrate deploy" never uses it.
    shadowDatabaseUrl: process.env.DATABASE_URL_SHADOW,
  },
});

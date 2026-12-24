// `pnpm seed:super-admin`: makes the first Super Admin (Step 8 plan, piece 8.3).
// The same start-up as main.ts, without a web server: the same modules, the same database login
// (app_user), so every database rule applies here too.
//
// Exit codes, for scripts: 0 done · 1 failed (bad input, wrong password, error) · 2 a Super Admin
// already exists (so a deploy script can treat "already done" differently from "broken").
import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { AppLogger } from './common/app.logger.js';
import { loadLocalEnvFile } from './config/env.js';
import { inputFromEnv, inputFromTerminal } from './modules/identity/api/super-admin-seed.input.js';
import { SuperAdminSeedService } from './modules/identity/application/super-admin-seed.service.js';

loadLocalEnvFile();

const input = inputFromEnv(process.env) ?? (await inputFromTerminal());
if (typeof input === 'string') {
  console.error(input);
  process.exit(1);
}

// Only warnings and errors: this is a command, not a server.
const logger = new AppLogger({ json: process.env.NODE_ENV === 'production' });
logger.setLogLevels(['warn', 'error', 'fatal']);
const app = await NestFactory.createApplicationContext(AppModule, { logger });
let exitCode = 1;
try {
  const result = await app.get(SuperAdminSeedService).seed(input);
  switch (result.outcome) {
    case 'created':
      console.log(`Created ${input.email} as the first Super Admin. They can sign in now.`);
      exitCode = 0;
      break;
    case 'promoted':
      console.log(`${input.email} (an existing account) is now the first Super Admin.`);
      exitCode = 0;
      break;
    case 'wrong-password':
      console.error(`${input.email} already has an account, and that is not its password.`);
      break;
    case 'already-exists':
      console.error('A Super Admin already exists. More admins are invited by a Super Admin.');
      exitCode = 2;
      break;
  }
} finally {
  await app.close();
}
process.exit(exitCode);

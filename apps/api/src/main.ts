import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { ENV } from './config/config.module.js';
import { loadLocalEnvFile, type Env } from './config/env.js';

loadLocalEnvFile();

const app = await NestFactory.create(AppModule);
// Runs onApplicationShutdown hooks (e.g. closing the database pool) on SIGTERM / Ctrl+C.
app.enableShutdownHooks();

const env = app.get<Env>(ENV);
await app.listen(env.PORT);

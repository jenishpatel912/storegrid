import { NestFactory } from '@nestjs/core';
import { AppModule } from './app.module.js';
import { setUpApp } from './app.setup.js';
import { AppLogger } from './common/app.logger.js';
import { ENV } from './config/config.module.js';
import { loadLocalEnvFile, type Env } from './config/env.js';

loadLocalEnvFile();

// bufferLogs: start-up messages wait until our logger is set, so they get the same format.
const app = await NestFactory.create(AppModule, { bufferLogs: true });
const env = app.get<Env>(ENV);
app.useLogger(new AppLogger({ json: env.NODE_ENV === 'production' }));
setUpApp(app);
// Runs onApplicationShutdown hooks (e.g. closing the database pool) on SIGTERM / Ctrl+C.
app.enableShutdownHooks();

await app.listen(env.PORT);

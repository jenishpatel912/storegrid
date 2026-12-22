import { Global, Module } from '@nestjs/common';
import { parseEnv } from './env.js';

/** Injection token for the validated settings: `@Inject(ENV) private readonly env: Env`. */
export const ENV = Symbol('ENV');

// Global, so every module can inject ENV without importing this module.
@Global()
@Module({
  providers: [{ provide: ENV, useFactory: () => parseEnv(process.env) }],
  exports: [ENV],
})
export class AppConfigModule {}

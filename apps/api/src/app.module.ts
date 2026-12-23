import { Module } from '@nestjs/common';
import { ClsModule } from 'nestjs-cls';
import { AppConfigModule } from './config/config.module.js';
import { HealthModule } from './modules/health/health.module.js';

@Module({
  imports: [
    AppConfigModule,
    // Gives every HTTP request its own context (AsyncLocalStorage), read by StoreContext.
    ClsModule.forRoot({ global: true, middleware: { mount: true } }),
    HealthModule,
  ],
})
export class AppModule {}

import { Module } from '@nestjs/common';
import { APP_FILTER, APP_PIPE } from '@nestjs/core';
import { ClsModule } from 'nestjs-cls';
import { ProblemDetailsFilter } from './common/problem-details.filter.js';
import { ValidationPipe } from './common/validation.pipe.js';
import { AppConfigModule } from './config/config.module.js';
import { CartModule } from './modules/cart/cart.module.js';
import { CatalogModule } from './modules/catalog/catalog.module.js';
import { HealthModule } from './modules/health/health.module.js';
import { IdentityModule } from './modules/identity/identity.module.js';
import { OrdersModule } from './modules/orders/orders.module.js';
import { PlatformTeamModule } from './modules/platform-team/platform-team.module.js';
import { TeamModule } from './modules/team/team.module.js';

@Module({
  imports: [
    AppConfigModule,
    // The request context itself is started per request in app.setup.ts.
    ClsModule.forRoot({ global: true }),
    HealthModule,
    IdentityModule,
    TeamModule,
    PlatformTeamModule,
    CatalogModule,
    CartModule,
    OrdersModule,
  ],
  providers: [
    // Registered as providers (not in main.ts) so tests that build AppModule get them too.
    { provide: APP_PIPE, useClass: ValidationPipe },
    { provide: APP_FILTER, useClass: ProblemDetailsFilter },
  ],
})
export class AppModule {}

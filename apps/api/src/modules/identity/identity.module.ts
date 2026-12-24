import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { AuthController } from './api/auth.controller.js';
import { AuthGuard } from './api/auth.guard.js';
import { MeController } from './api/me.controller.js';
import { LoginService } from './application/login.service.js';
import { SuperAdminSeedService } from './application/super-admin-seed.service.js';
import { MyStoresService } from './application/my-stores.service.js';
import { ProfileService } from './application/profile.service.js';
import { SessionsService } from './application/sessions.service.js';
import { SignUpService } from './application/sign-up.service.js';
import { UsersService } from './application/users.service.js';
import { AccessTokens } from './infrastructure/access-tokens.js';
import { PasswordHasher } from './infrastructure/password-hasher.js';
import { SessionsRepository } from './infrastructure/sessions.repository.js';
import { UsersRepository } from './infrastructure/users.repository.js';

/** Owns `users` and `sessions`: sign-up, sign-in, tokens, and the guard that checks them. */
@Module({
  imports: [DatabaseModule, StoresModule, AccessModule],
  controllers: [AuthController, MeController],
  providers: [
    // Global: runs before every route of every module (locked by default).
    { provide: APP_GUARD, useClass: AuthGuard },
    SignUpService,
    ProfileService,
    MyStoresService,
    // Used by the seed-super-admin command (src/seed-super-admin.ts), not by a route.
    SuperAdminSeedService,
    LoginService,
    SessionsService,
    UsersService,
    PasswordHasher,
    AccessTokens,
    UsersRepository,
    SessionsRepository,
  ],
  // UsersService: emails for the team module (members list), without the password hash.
  exports: [UsersService],
})
export class IdentityModule {}

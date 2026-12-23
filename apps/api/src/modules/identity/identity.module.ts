import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { AuthController } from './api/auth.controller.js';
import { LoginService } from './application/login.service.js';
import { SessionsService } from './application/sessions.service.js';
import { SignUpService } from './application/sign-up.service.js';
import { AccessTokens } from './infrastructure/access-tokens.js';
import { PasswordHasher } from './infrastructure/password-hasher.js';
import { SessionsRepository } from './infrastructure/sessions.repository.js';
import { UsersRepository } from './infrastructure/users.repository.js';

/** Owns `users` (later `sessions`): sign-up, sign-in, tokens. */
@Module({
  imports: [DatabaseModule, StoresModule, AccessModule],
  controllers: [AuthController],
  providers: [
    SignUpService,
    LoginService,
    SessionsService,
    PasswordHasher,
    AccessTokens,
    UsersRepository,
    SessionsRepository,
  ],
})
export class IdentityModule {}

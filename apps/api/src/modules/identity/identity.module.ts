import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { AuthController } from './api/auth.controller.js';
import { SignUpService } from './application/sign-up.service.js';
import { PasswordHasher } from './infrastructure/password-hasher.js';
import { UsersRepository } from './infrastructure/users.repository.js';

/** Owns `users` (later `sessions`): sign-up, sign-in, tokens. */
@Module({
  imports: [DatabaseModule, StoresModule, AccessModule],
  controllers: [AuthController],
  providers: [SignUpService, PasswordHasher, UsersRepository],
})
export class IdentityModule {}

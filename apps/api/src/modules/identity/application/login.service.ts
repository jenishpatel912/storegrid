import { Injectable, UnauthorizedException } from '@nestjs/common';
import type { LoginInput } from '../api/login.schema.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { type UserRecord, UsersRepository } from '../infrastructure/users.repository.js';
import { type ClientInfo, type IssuedTokens, SessionsService } from './sessions.service.js';

/** R2: sign in with email and password. */
@Injectable()
export class LoginService {
  constructor(
    private readonly users: UsersRepository,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionsService,
  ) {}

  async login(
    input: LoginInput,
    client: ClientInfo,
  ): Promise<{ user: UserRecord; tokens: IssuedTokens }> {
    const found = await this.users.findCredentials(input.email);
    // Always check a password, even for an unknown email (see verifyOrReject).
    const ok = await this.passwords.verifyOrReject(found?.passwordHash, input.password);
    if (!found || !ok) {
      // One message for both cases: never say whether the email has an account.
      throw new UnauthorizedException('Email or password is incorrect.');
    }
    const user = { id: found.id, email: found.email };
    return { user, tokens: await this.sessions.start(user.id, client) };
  }
}

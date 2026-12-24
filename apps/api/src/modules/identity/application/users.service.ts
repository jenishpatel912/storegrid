import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { type UserRecord, UsersRepository } from '../infrastructure/users.repository.js';
import { type ClientInfo, type IssuedTokens, SessionsService } from './sessions.service.js';

/**
 * What other modules may know and do about users: id and email, never the password hash.
 * Used by the team module: the members list, and accounts made from an invitation (9.4).
 */
@Injectable()
export class UsersService {
  constructor(
    private readonly users: UsersRepository,
    private readonly passwords: PasswordHasher,
    private readonly sessions: SessionsService,
  ) {}

  /** The id of the account with this email (already normalized: trimmed, lowercase), or null. */
  async idByEmail(email: string): Promise<string | null> {
    return (await this.users.findIdByEmail(email))?.id ?? null;
  }

  /** Email by user id, for the given ids. One query, however many ids. */
  async emailsByIds(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const users = await this.users.findManyByIds(ids);
    return new Map(users.map((user) => [user.id, user.email]));
  }

  /** Call before the transaction: hashing takes ~20 ms, and a transaction holds a connection. */
  hashPassword(password: string): Promise<string> {
    return this.passwords.hash(password);
  }

  /** A new account in the caller's transaction, or null if the email was taken meanwhile. */
  createAccount(tx: TenantTx, email: string, passwordHash: string): Promise<UserRecord | null> {
    return this.users.insert(tx, { email, passwordHash });
  }

  /** Signs the user in (a new session), after the account's transaction has committed. */
  startSession(userId: string, client: ClientInfo): Promise<IssuedTokens> {
    return this.sessions.start(userId, client);
  }
}

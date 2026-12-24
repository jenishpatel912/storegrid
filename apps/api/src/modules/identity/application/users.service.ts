import { Injectable } from '@nestjs/common';
import { UsersRepository } from '../infrastructure/users.repository.js';

/**
 * What other modules may know about users: id and email, never the password hash.
 * Used by the team module (members list now; invited accounts in 9.4).
 */
@Injectable()
export class UsersService {
  constructor(private readonly users: UsersRepository) {}

  /** Email by user id, for the given ids. One query, however many ids. */
  async emailsByIds(ids: string[]): Promise<Map<string, string>> {
    if (ids.length === 0) return new Map();
    const users = await this.users.findManyByIds(ids);
    return new Map(users.map((user) => [user.id, user.email]));
  }
}

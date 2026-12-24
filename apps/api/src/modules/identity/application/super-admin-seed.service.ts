import { Injectable } from '@nestjs/common';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import { PlatformAccessService } from '../../access/application/platform-access.service.js';
import type { SuperAdminSeedInput } from '../api/super-admin-seed.input.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { UsersRepository } from '../infrastructure/users.repository.js';

const RACED = 'This email was registered at the same moment. Run the command again.';

export type SeedResult =
  | { outcome: 'created' | 'promoted'; userId: string }
  | { outcome: 'already-exists' }
  | { outcome: 'wrong-password' };

/**
 * R15: the first Super Admin, made by a command on the server (`pnpm seed:super-admin`), never by
 * sign-up. Later admins are invited by a Super Admin (R16).
 *
 *   no Super Admin yet + new email       → a new account, made Super Admin       ('created')
 *   no Super Admin yet + existing email  → that account, if the password is its  ('promoted')
 *   a Super Admin exists                 → refused                               ('already-exists')
 */
@Injectable()
export class SuperAdminSeedService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly passwords: PasswordHasher,
    private readonly users: UsersRepository,
    private readonly platformAccess: PlatformAccessService,
  ) {}

  async seed(input: SuperAdminSeedInput): Promise<SeedResult> {
    // 1. Friendly early answer. Not the real guard: two commands at once can both pass it.
    if (await this.platformAccess.superAdminExists()) return { outcome: 'already-exists' };

    // 2. An existing account becomes Super Admin only with its own password: whoever runs the
    //    command must not be able to take over someone else's account.
    const existing = await this.users.findCredentials(input.email);
    if (existing && !(await this.passwords.verifyOrReject(existing.passwordHash, input.password)))
      return { outcome: 'wrong-password' };
    // Either the existing account, or the new one to create. Hashing takes ~20 ms: done before
    // the transaction, which holds a pooled connection.
    const account: { id: string } | { email: string; passwordHash: string } = existing
      ? { id: existing.id }
      : { email: input.email, passwordHash: await this.passwords.hash(input.password) };

    // 3. The real guard: one transaction, one command at a time (see makeFirstSuperAdmin).
    const userId = await this.tenantDb.runOnPlatform((tx) =>
      this.platformAccess.makeFirstSuperAdmin(tx, async () => {
        if ('id' in account) return account.id;
        const user = await this.users.insert(tx, account);
        if (!user) throw new Error(RACED);
        return user.id;
      }),
    );
    if (!userId) return { outcome: 'already-exists' };
    return { outcome: existing ? 'promoted' : 'created', userId };
  }
}

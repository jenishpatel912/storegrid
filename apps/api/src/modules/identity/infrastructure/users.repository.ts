import { Injectable } from '@nestjs/common';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

export interface UserRecord {
  id: string;
  email: string;
}

/** The only code that queries `users` (module rule 2). The password hash never leaves this module. */
@Injectable()
export class UsersRepository {
  async emailExists(tx: TenantTx, email: string): Promise<boolean> {
    return (await tx.user.count({ where: { email } })) > 0;
  }

  /** The new user, or `null` if the email was taken in the meantime (see `uniqueViolation`). */
  async insert(
    tx: TenantTx,
    data: { email: string; passwordHash: string },
  ): Promise<UserRecord | null> {
    try {
      return await tx.user.create({ data, select: { id: true, email: true } });
    } catch (error) {
      if (uniqueViolation(error) === 'users_email_key') return null;
      throw error;
    }
  }
}

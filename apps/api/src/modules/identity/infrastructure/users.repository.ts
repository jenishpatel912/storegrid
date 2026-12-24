import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '../../../generated/prisma/client.js';
import { PRISMA } from '../../../platform/database/prisma.js';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

export interface UserRecord {
  id: string;
  email: string;
}

/** The only code that queries `users` (module rule 2). The password hash never leaves this module. */
@Injectable()
export class UsersRepository {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async findProfile(id: string): Promise<(UserRecord & { createdAt: Date }) | null> {
    return this.prisma.user.findUnique({
      where: { id },
      select: { id: true, email: true, createdAt: true },
    });
  }

  async findIdByEmail(email: string): Promise<{ id: string } | null> {
    return this.prisma.user.findUnique({ where: { email }, select: { id: true } });
  }

  /** Several users by id; ids that do not exist are left out. */
  async findManyByIds(ids: string[]): Promise<UserRecord[]> {
    return this.prisma.user.findMany({
      where: { id: { in: ids } },
      select: { id: true, email: true },
    });
  }

  /** For sign-in only: the one place the password hash is read. */
  async findCredentials(email: string): Promise<(UserRecord & { passwordHash: string }) | null> {
    return this.prisma.user.findUnique({
      where: { email },
      select: { id: true, email: true, passwordHash: true },
    });
  }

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

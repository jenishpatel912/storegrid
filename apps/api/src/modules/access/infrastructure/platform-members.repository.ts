import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '../../../generated/prisma/client.js';
import { PRISMA } from '../../../platform/database/prisma.js';

/** Queries `platform_members` (module rule 2). A platform table: no store, no RLS. */
@Injectable()
export class PlatformMembersRepository {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async exists(userId: string): Promise<boolean> {
    return (await this.prisma.platformMember.count({ where: { userId } })) > 0;
  }
}

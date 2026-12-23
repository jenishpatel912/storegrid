import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '../../../generated/prisma/client.js';
import { PRISMA } from '../../../platform/database/prisma.js';
import type { SessionState } from '../domain/refresh-token.js';

/** The only code that queries `sessions` (a platform table: no store, no RLS). */
@Injectable()
export class SessionsRepository {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async create(session: {
    userId: string;
    tokenHash: string;
    expiresAt: Date;
    userAgent: string | null;
    ip: string | null;
  }): Promise<{ id: string }> {
    return this.prisma.session.create({ data: session, select: { id: true } });
  }

  async find(id: string): Promise<(SessionState & { userId: string }) | null> {
    return this.prisma.session.findUnique({
      where: { id },
      select: {
        userId: true,
        tokenHash: true,
        previousTokenHash: true,
        rotatedAt: true,
        lastUsedAt: true,
        expiresAt: true,
        revokedAt: true,
      },
    });
  }

  /**
   * Replaces the token, but only if `currentHash` is still the current one (optimistic locking).
   * Two refreshes with the same token at the same moment: the database runs the two UPDATEs one
   * after the other, so only the first matches; the second changes 0 rows and returns false.
   */
  async rotate(id: string, currentHash: string, newHash: string): Promise<boolean> {
    const now = new Date();
    const { count } = await this.prisma.session.updateMany({
      where: { id, tokenHash: currentHash, revokedAt: null },
      data: {
        previousTokenHash: currentHash,
        tokenHash: newHash,
        rotatedAt: now,
        lastUsedAt: now,
      },
    });
    return count === 1;
  }

  async revoke(id: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async revokeAllOfUser(userId: string): Promise<number> {
    const { count } = await this.prisma.session.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return count;
  }
}

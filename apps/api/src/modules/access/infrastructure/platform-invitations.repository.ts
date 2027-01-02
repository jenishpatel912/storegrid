import { Injectable } from '@nestjs/common';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { PlatformPermission } from '../domain/permissions.js';

export interface PlatformInvitationRecord {
  id: string;
  email: string;
  role: { id: string; name: string; permissions: PlatformPermission[] };
  invitedById: string;
  expiresAt: Date;
  createdAt: Date;
}

const INVITATION_FIELDS = {
  id: true,
  email: true,
  invitedById: true,
  expiresAt: true,
  createdAt: true,
  role: {
    select: {
      id: true,
      name: true,
      permissions: { select: { permissionKey: true }, orderBy: { permissionKey: 'asc' } },
    },
  },
} as const;

function toRecord(row: {
  id: string;
  email: string;
  invitedById: string;
  expiresAt: Date;
  createdAt: Date;
  role: { id: string; name: string; permissions: { permissionKey: string }[] };
}): PlatformInvitationRecord {
  return {
    ...row,
    role: {
      ...row.role,
      // The keys come from the permissions table, which a test keeps equal to PLATFORM_PERMISSIONS.
      permissions: row.role.permissions.map((p) => p.permissionKey as PlatformPermission),
    },
  };
}

/**
 * Queries `platform_invitations` (module rule 2). Every row is a waiting invite (Step 9). No store
 * and no RLS: the platform guard protects the routes that use it.
 */
@Injectable()
export class PlatformInvitationsRepository {
  /** The new invite's id, or null when this email already has a waiting invite. */
  async create(
    tx: TenantTx,
    invitation: {
      email: string;
      roleId: string;
      invitedById: string;
      tokenHash: string;
      expiresAt: Date;
    },
  ): Promise<{ id: string } | null> {
    try {
      return await tx.platformInvitation.create({ data: invitation, select: { id: true } });
    } catch (error) {
      // The unique index is the real guard: two invites at the same moment, one wins.
      if (uniqueViolation(error) === 'platform_invitations_email_key') return null;
      throw error;
    }
  }

  /** Removes this email's invite if it has expired, so the person can be invited again. */
  async deleteExpired(tx: TenantTx, email: string, now: Date): Promise<void> {
    await tx.platformInvitation.deleteMany({ where: { email, expiresAt: { lte: now } } });
  }

  /** Every waiting invite, newest first. */
  async list(tx: TenantTx): Promise<PlatformInvitationRecord[]> {
    const rows = await tx.platformInvitation.findMany({
      orderBy: { createdAt: 'desc' },
      select: INVITATION_FIELDS,
    });
    return rows.map(toRecord);
  }

  async findById(tx: TenantTx, id: string): Promise<PlatformInvitationRecord | null> {
    const row = await tx.platformInvitation.findUnique({
      where: { id },
      select: INVITATION_FIELDS,
    });
    return row && toRecord(row);
  }

  /** The waiting, unexpired invite whose token has this hash, or null. */
  async findValidByTokenHash(
    tx: TenantTx,
    tokenHash: string,
    now: Date,
  ): Promise<PlatformInvitationRecord | null> {
    const row = await tx.platformInvitation.findFirst({
      where: { tokenHash, expiresAt: { gt: now } },
      select: INVITATION_FIELDS,
    });
    return row && toRecord(row);
  }

  /**
   * Deletes the invite only if it is still there and unexpired. Two accepts at the same moment
   * both try; the second waits for the first one's row lock, then finds the row gone: false.
   */
  async consume(tx: TenantTx, id: string, now: Date): Promise<boolean> {
    const { count } = await tx.platformInvitation.deleteMany({
      where: { id, expiresAt: { gt: now } },
    });
    return count === 1;
  }

  /** False if it was already gone (accepted or revoked by someone else meanwhile). */
  async delete(tx: TenantTx, id: string): Promise<boolean> {
    const { count } = await tx.platformInvitation.deleteMany({ where: { id } });
    return count === 1;
  }
}

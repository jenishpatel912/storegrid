import { Injectable } from '@nestjs/common';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { StorePermission } from '../domain/permissions.js';

export interface InvitationRecord {
  id: string;
  email: string;
  role: { id: string; name: string; permissions: StorePermission[] };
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
}): InvitationRecord {
  return {
    ...row,
    role: {
      ...row.role,
      permissions: row.role.permissions.map((p) => p.permissionKey as StorePermission),
    },
  };
}

/** Queries `store_invitations` (module rule 2). Every row is a waiting invite. */
@Injectable()
export class InvitationsRepository {
  /** The new invite's id, or null when this email already has a waiting invite here. */
  async create(
    tx: TenantTx,
    invitation: {
      storeId: string;
      email: string;
      roleId: string;
      invitedById: string;
      tokenHash: string;
      expiresAt: Date;
    },
  ): Promise<{ id: string } | null> {
    try {
      return await tx.storeInvitation.create({ data: invitation, select: { id: true } });
    } catch (error) {
      // The unique index is the real guard: two invites at the same moment, one wins.
      if (uniqueViolation(error) === 'store_invitations_store_id_email_key') return null;
      throw error;
    }
  }

  /** Removes this email's invite if it has expired, so the person can be invited again. */
  async deleteExpired(tx: TenantTx, storeId: string, email: string, now: Date): Promise<void> {
    await tx.storeInvitation.deleteMany({ where: { storeId, email, expiresAt: { lte: now } } });
  }

  /** The store's waiting invites, newest first. */
  async listInStore(tx: TenantTx, storeId: string): Promise<InvitationRecord[]> {
    const rows = await tx.storeInvitation.findMany({
      where: { storeId },
      orderBy: { createdAt: 'desc' },
      select: INVITATION_FIELDS,
    });
    return rows.map(toRecord);
  }

  async findById(tx: TenantTx, storeId: string, id: string): Promise<InvitationRecord | null> {
    const row = await tx.storeInvitation.findFirst({
      where: { id, storeId },
      select: INVITATION_FIELDS,
    });
    return row && toRecord(row);
  }

  /** The waiting, unexpired invite whose token has this hash, or null. */
  async findValidByTokenHash(
    tx: TenantTx,
    storeId: string,
    tokenHash: string,
    now: Date,
  ): Promise<InvitationRecord | null> {
    const row = await tx.storeInvitation.findFirst({
      where: { storeId, tokenHash, expiresAt: { gt: now } },
      select: INVITATION_FIELDS,
    });
    return row && toRecord(row);
  }

  /**
   * Deletes the invite only if it is still there and unexpired. Two accepts at the same moment
   * both try; the second waits for the first one's row lock, then finds the row gone: false.
   */
  async consume(tx: TenantTx, storeId: string, id: string, now: Date): Promise<boolean> {
    const { count } = await tx.storeInvitation.deleteMany({
      where: { id, storeId, expiresAt: { gt: now } },
    });
    return count === 1;
  }

  /** False if it was already gone (accepted or revoked by someone else meanwhile). */
  async delete(tx: TenantTx, storeId: string, id: string): Promise<boolean> {
    const { count } = await tx.storeInvitation.deleteMany({ where: { id, storeId } });
    return count === 1;
  }
}

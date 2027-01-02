import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '../../../generated/prisma/client.js';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import { PRISMA } from '../../../platform/database/prisma.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { PlatformPermission } from '../domain/permissions.js';

export interface PlatformStaffRecord {
  userId: string;
  joinedAt: Date;
  role: { id: string; name: string; isSystem: boolean; permissions: PlatformPermission[] };
}

const STAFF_FIELDS = {
  userId: true,
  createdAt: true,
  role: {
    select: {
      id: true,
      name: true,
      isSystem: true,
      permissions: { select: { permissionKey: true }, orderBy: { permissionKey: 'asc' } },
    },
  },
} as const;

function toStaff(row: {
  userId: string;
  createdAt: Date;
  role: { id: string; name: string; isSystem: boolean; permissions: { permissionKey: string }[] };
}): PlatformStaffRecord {
  return {
    userId: row.userId,
    joinedAt: row.createdAt,
    role: {
      ...row.role,
      // The keys come from the permissions table, which a test keeps equal to PLATFORM_PERMISSIONS.
      permissions: row.role.permissions.map((p) => p.permissionKey as PlatformPermission),
    },
  };
}

/**
 * Queries `platform_members` and `platform_roles` (module rule 2). Platform tables: no store, no
 * RLS; the API's guards protect them.
 */
@Injectable()
export class PlatformMembersRepository {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async exists(userId: string): Promise<boolean> {
    return (await this.prisma.platformMember.count({ where: { userId } })) > 0;
  }

  /** Is the user platform staff whose platform role has `permission`? One indexed lookup each. */
  async hasPermission(userId: string, permission: PlatformPermission): Promise<boolean> {
    const found = await this.prisma.platformMember.findFirst({
      where: { userId, role: { permissions: { some: { permissionKey: permission } } } },
      select: { userId: true },
    });
    return found !== null;
  }

  /** Everyone who works for StoreGrid, longest-serving first. */
  async list(tx: TenantTx): Promise<PlatformStaffRecord[]> {
    const rows = await tx.platformMember.findMany({
      orderBy: [{ createdAt: 'asc' }, { userId: 'asc' }],
      select: STAFF_FIELDS,
    });
    return rows.map(toStaff);
  }

  async find(tx: TenantTx, userId: string): Promise<PlatformStaffRecord | null> {
    const row = await tx.platformMember.findUnique({ where: { userId }, select: STAFF_FIELDS });
    return row && toStaff(row);
  }

  /**
   * Waits until no other transaction is changing platform staff, and holds that turn until this
   * transaction ends (Postgres advisory lock). Two Super Admins demoting each other at the same
   * moment then run one after the other, and the second sees the first change. One lock for the
   * whole platform: staff changes are rare, so nobody waits in practice.
   */
  async lockStaff(tx: TenantTx): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('storegrid:platform-staff'))`;
  }

  async countSuperAdmins(tx: TenantTx): Promise<number> {
    return tx.platformMember.count({ where: { role: { isSystem: true } } });
  }

  /** False when the person is already platform staff (`user_id` is the key: one role each). */
  async create(
    tx: TenantTx,
    member: { userId: string; roleId: string; invitedById: string },
  ): Promise<boolean> {
    try {
      await tx.platformMember.create({ data: member });
      return true;
    } catch (error) {
      if (uniqueViolation(error) === 'platform_members_pkey') return false;
      throw error;
    }
  }

  async changeRole(tx: TenantTx, userId: string, roleId: string): Promise<void> {
    await tx.platformMember.update({ where: { userId }, data: { roleId } });
  }

  async delete(tx: TenantTx, userId: string): Promise<void> {
    await tx.platformMember.delete({ where: { userId } });
  }

  /** The permissions of the user's platform role; empty if they are not platform staff. */
  async permissionsOf(tx: TenantTx, userId: string): Promise<PlatformPermission[]> {
    const rows = await tx.platformRolePermission.findMany({
      where: { role: { members: { some: { userId } } } },
      select: { permissionKey: true },
    });
    // The keys come from the permissions table, which a test keeps equal to PLATFORM_PERMISSIONS.
    return rows.map((r) => r.permissionKey as PlatformPermission);
  }

  /** Is anyone a Super Admin (the one system role, `is_system`)? Pass `tx` inside a transaction. */
  async superAdminExists(db: TenantTx | PrismaClient = this.prisma): Promise<boolean> {
    return (await db.platformMember.count({ where: { role: { isSystem: true } } })) > 0;
  }

  /**
   * Waits until no other transaction is making the first Super Admin, and holds that turn until
   * this transaction ends (Postgres advisory lock). Two commands started at the same moment then
   * run one after the other, so the second one sees the first one's Super Admin.
   */
  async lockFirstSuperAdmin(tx: TenantTx): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('storegrid:first-super-admin'))`;
  }

  /** `invited_by` stays NULL: the first Super Admin is made by a command, not invited. */
  async addSuperAdmin(tx: TenantTx, userId: string): Promise<void> {
    const role = await tx.platformRole.findFirstOrThrow({
      where: { isSystem: true },
      select: { id: true },
    });
    await tx.platformMember.create({ data: { userId, roleId: role.id } });
  }
}

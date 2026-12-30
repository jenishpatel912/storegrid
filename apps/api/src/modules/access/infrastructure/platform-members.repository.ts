import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '../../../generated/prisma/client.js';
import { PRISMA } from '../../../platform/database/prisma.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { PlatformPermission } from '../domain/permissions.js';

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

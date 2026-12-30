import { Injectable } from '@nestjs/common';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { PlatformPermission } from '../domain/permissions.js';

export interface PlatformRoleRecord {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: PlatformPermission[];
}

const ROLE_FIELDS = {
  id: true,
  name: true,
  isSystem: true,
  permissions: { select: { permissionKey: true }, orderBy: { permissionKey: 'asc' } },
} as const;

/**
 * Queries `platform_roles` and `platform_role_permissions`, and the platform part of `permissions`
 * (module rule 2). No store and no RLS: the platform guard protects these routes (Step 4).
 */
@Injectable()
export class PlatformRolesRepository {
  async permissionCatalog(tx: TenantTx): Promise<{ key: string; description: string }[]> {
    return tx.permission.findMany({
      where: { scope: 'platform' },
      select: { key: true, description: true },
      orderBy: { key: 'asc' },
    });
  }

  /** Oldest first, so Super Admin (made by the migration) comes first. */
  async list(tx: TenantTx): Promise<(PlatformRoleRecord & { memberCount: number })[]> {
    const rows = await tx.platformRole.findMany({
      orderBy: { createdAt: 'asc' },
      select: { ...ROLE_FIELDS, _count: { select: { members: true } } },
    });
    return rows.map(({ _count, ...row }) => ({ ...toRecord(row), memberCount: _count.members }));
  }

  /** The new role's id, or null when the name is taken (the unique index decides). */
  async create(
    tx: TenantTx,
    role: { name: string; permissions: readonly PlatformPermission[] },
  ): Promise<{ id: string } | null> {
    const created = await whenNameFree(() =>
      tx.platformRole.create({ data: { name: role.name }, select: { id: true } }),
    );
    if (!created) return null;
    await this.addPermissions(tx, created.id, role.permissions);
    return created;
  }

  /**
   * The role, locked until this transaction ends (SELECT ... FOR UPDATE): two edits of one role
   * cannot mix their lists, and nobody can be given the role while it is being deleted.
   */
  async findAndLock(tx: TenantTx, roleId: string): Promise<PlatformRoleRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM platform_roles WHERE id = ${roleId}::uuid FOR UPDATE`;
    if (locked.length === 0) return null;
    const row = await tx.platformRole.findUniqueOrThrow({
      where: { id: roleId },
      select: ROLE_FIELDS,
    });
    return toRecord(row);
  }

  /** A role, or null. No lock: for giving the role to someone. */
  async findById(tx: TenantTx, roleId: string): Promise<PlatformRoleRecord | null> {
    const row = await tx.platformRole.findUnique({ where: { id: roleId }, select: ROLE_FIELDS });
    return row && toRecord(row);
  }

  /** Changes the name and/or the permission list. False when the new name is taken. */
  async update(
    tx: TenantTx,
    roleId: string,
    changes: { name?: string; permissions?: readonly PlatformPermission[] },
  ): Promise<boolean> {
    const renamed = await whenNameFree(() =>
      tx.platformRole.update({
        where: { id: roleId },
        // updatedAt is set even when only the permissions change: it records the last edit.
        data: { name: changes.name, updatedAt: new Date() },
        select: { id: true },
      }),
    );
    if (!renamed) return false;
    if (changes.permissions) {
      await tx.platformRolePermission.deleteMany({ where: { roleId } });
      await this.addPermissions(tx, roleId, changes.permissions);
    }
    return true;
  }

  /** Does anyone hold the role, or does a waiting invitation use it? */
  async isInUse(tx: TenantTx, roleId: string): Promise<boolean> {
    const [members, invitations] = await Promise.all([
      tx.platformMember.count({ where: { roleId } }),
      tx.platformInvitation.count({ where: { roleId } }),
    ]);
    return members + invitations > 0;
  }

  /** Its platform_role_permissions rows go with it (ON DELETE CASCADE). */
  async delete(tx: TenantTx, roleId: string): Promise<void> {
    await tx.platformRole.delete({ where: { id: roleId } });
  }

  private async addPermissions(
    tx: TenantTx,
    roleId: string,
    permissions: readonly PlatformPermission[],
  ): Promise<void> {
    await tx.platformRolePermission.createMany({
      data: permissions.map((permissionKey) => ({ roleId, permissionKey })),
    });
  }
}

function toRecord(row: {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: { permissionKey: string }[];
}): PlatformRoleRecord {
  return {
    id: row.id,
    name: row.name,
    isSystem: row.isSystem,
    // The keys come from the permissions table, which a test keeps equal to PLATFORM_PERMISSIONS.
    permissions: row.permissions.map((p) => p.permissionKey as PlatformPermission),
  };
}

/** Runs the write; `null` if it broke "one name per platform role" (the unique index decides). */
async function whenNameFree<T>(write: () => Promise<T>): Promise<T | null> {
  try {
    return await write();
  } catch (error) {
    if (uniqueViolation(error) === 'platform_roles_name_key') return null;
    throw error;
  }
}

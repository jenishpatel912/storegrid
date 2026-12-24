import { Injectable } from '@nestjs/common';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { StorePermission } from '../domain/permissions.js';

export interface RoleRecord {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: StorePermission[];
}

const ROLE_FIELDS = {
  id: true,
  name: true,
  isSystem: true,
  permissions: { select: { permissionKey: true }, orderBy: { permissionKey: 'asc' } },
} as const;

/** Queries `permissions`, `roles` and `role_permissions` (module rule 2). */
@Injectable()
export class RolesRepository {
  async storePermissionKeys(tx: TenantTx): Promise<string[]> {
    const rows = await tx.permission.findMany({
      where: { scope: 'store' },
      select: { key: true },
      orderBy: { key: 'asc' },
    });
    return rows.map((row) => row.key);
  }

  /** The fixed list with descriptions. `permissions` has no RLS: it is the same for every store. */
  async storePermissionCatalog(tx: TenantTx): Promise<{ key: string; description: string }[]> {
    return tx.permission.findMany({
      where: { scope: 'store' },
      select: { key: true, description: true },
      orderBy: { key: 'asc' },
    });
  }

  /**
   * A role with its permissions. Runs inside the store's transaction: RLS checks `storeId`.
   * Returns null when the store already has a role with this name (unique index).
   */
  async createRole(
    tx: TenantTx,
    role: { storeId: string; name: string; isSystem: boolean; permissionKeys: readonly string[] },
  ): Promise<{ id: string } | null> {
    const created = await whenNameFree(() =>
      tx.role.create({
        data: { storeId: role.storeId, name: role.name, isSystem: role.isSystem },
        select: { id: true },
      }),
    );
    if (!created) return null;
    await this.addPermissions(tx, role.storeId, created.id, role.permissionKeys);
    return created;
  }

  /** Every role of the store `tx` is in, oldest first (so Owner, then Staff, then custom roles). */
  async listInStore(tx: TenantTx): Promise<(RoleRecord & { memberCount: number })[]> {
    const rows = await tx.role.findMany({
      orderBy: { createdAt: 'asc' },
      select: { ...ROLE_FIELDS, _count: { select: { memberships: true } } },
    });
    return rows.map(({ _count, ...row }) => ({
      ...toRecord(row),
      memberCount: _count.memberships,
    }));
  }

  /**
   * Finds the role and locks its row until this transaction ends (SELECT ... FOR UPDATE).
   * A second change to the same role waits here, then sees the first change: two edits cannot
   * mix their permission lists, and a member cannot be given the role while it is being deleted.
   * `null` when the store `tx` is in has no such role (RLS hides other stores' roles).
   */
  async findAndLock(tx: TenantTx, roleId: string): Promise<RoleRecord | null> {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM roles WHERE id = ${roleId}::uuid FOR UPDATE`;
    if (locked.length === 0) return null;
    const row = await tx.role.findUniqueOrThrow({ where: { id: roleId }, select: ROLE_FIELDS });
    return toRecord(row);
  }

  /** A role of the store `tx` is in, or null (RLS hides other stores' roles). No lock. */
  async findById(tx: TenantTx, roleId: string): Promise<RoleRecord | null> {
    const row = await tx.role.findUnique({ where: { id: roleId }, select: ROLE_FIELDS });
    return row && toRecord(row);
  }

  /** Changes the name and/or the permission list. False when the new name is taken. */
  async update(
    tx: TenantTx,
    role: { storeId: string; id: string },
    changes: { name?: string; permissionKeys?: readonly string[] },
  ): Promise<boolean> {
    const renamed = await whenNameFree(() =>
      tx.role.update({
        where: { id: role.id },
        // updatedAt is set even when only the permissions change: it records the last edit.
        data: { name: changes.name, updatedAt: new Date() },
        select: { id: true },
      }),
    );
    if (!renamed) return false;
    if (changes.permissionKeys) {
      await tx.rolePermission.deleteMany({ where: { roleId: role.id } });
      await this.addPermissions(tx, role.storeId, role.id, changes.permissionKeys);
    }
    return true;
  }

  /** Does anyone hold the role, or does a waiting invitation use it? */
  async isInUse(tx: TenantTx, roleId: string): Promise<boolean> {
    const [members, invitations] = await Promise.all([
      tx.membership.count({ where: { roleId } }),
      tx.storeInvitation.count({ where: { roleId } }),
    ]);
    return members + invitations > 0;
  }

  /** Deletes the role; its role_permissions rows go with it (ON DELETE CASCADE). */
  async delete(tx: TenantTx, roleId: string): Promise<void> {
    await tx.role.delete({ where: { id: roleId } });
  }

  private async addPermissions(
    tx: TenantTx,
    storeId: string,
    roleId: string,
    permissionKeys: readonly string[],
  ): Promise<void> {
    await tx.rolePermission.createMany({
      data: permissionKeys.map((permissionKey) => ({ storeId, roleId, permissionKey })),
    });
  }
}

function toRecord(row: {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: { permissionKey: string }[];
}): RoleRecord {
  return {
    id: row.id,
    name: row.name,
    isSystem: row.isSystem,
    // The keys come from the permissions table, which a test keeps equal to STORE_PERMISSIONS.
    permissions: row.permissions.map((p) => p.permissionKey as StorePermission),
  };
}

/**
 * Runs the insert or update; `null` if it broke "one name per store". The unique index is the real
 * guard: checking "is the name free?" first would let two requests both see "free".
 */
async function whenNameFree<T>(write: () => Promise<T>): Promise<T | null> {
  try {
    return await write();
  } catch (error) {
    if (uniqueViolation(error) === 'roles_store_id_name_key') return null;
    throw error;
  }
}

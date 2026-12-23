import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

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

  /** A role with its permissions. Runs inside the store's transaction: RLS checks `storeId`. */
  async createRole(
    tx: TenantTx,
    role: { storeId: string; name: string; isSystem: boolean; permissionKeys: readonly string[] },
  ): Promise<{ id: string }> {
    const created = await tx.role.create({
      data: { storeId: role.storeId, name: role.name, isSystem: role.isSystem },
      select: { id: true },
    });
    await tx.rolePermission.createMany({
      data: role.permissionKeys.map((permissionKey) => ({
        storeId: role.storeId,
        roleId: created.id,
        permissionKey,
      })),
    });
    return created;
  }
}

import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { StorePermission } from '../domain/permissions.js';

/** Queries `memberships` (module rule 2). */
@Injectable()
export class MembershipsRepository {
  async create(
    tx: TenantTx,
    membership: { storeId: string; userId: string; roleId: string },
  ): Promise<void> {
    await tx.membership.create({ data: membership });
  }

  /**
   * Is the user a member of the store (and, if `permission` is given, does their role have it)?
   * Two primary-key lookups: memberships (store_id, user_id), role_permissions (role_id, key).
   * `tx` must be in that store: Row-Level Security applies here too.
   */
  async hasAccess(
    tx: TenantTx,
    storeId: string,
    userId: string,
    permission: StorePermission | null,
  ): Promise<boolean> {
    const found = await tx.membership.findFirst({
      where: {
        storeId,
        userId,
        ...(permission && { role: { permissions: { some: { permissionKey: permission } } } }),
      },
      select: { userId: true },
    });
    return found !== null;
  }
}

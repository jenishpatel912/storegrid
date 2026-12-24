import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { StorePermission } from '../domain/permissions.js';

export interface MembershipOfUser {
  storeId: string;
  roleName: string;
  permissions: StorePermission[];
}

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

  /** The permissions of the user's role in the store `tx` is in; empty if not a member. */
  async permissionsOf(tx: TenantTx, storeId: string, userId: string): Promise<StorePermission[]> {
    const rows = await tx.rolePermission.findMany({
      where: { role: { memberships: { some: { storeId, userId } } } },
      select: { permissionKey: true },
    });
    return rows.map((row) => row.permissionKey as StorePermission);
  }

  /** How many people are members of the store `tx` is in (Row-Level Security picks the store). */
  async countInStore(tx: TenantTx): Promise<number> {
    return tx.membership.count();
  }

  /**
   * Every store the user belongs to, with the role they hold there and its permissions.
   * `tx` must have no store set (TenantDb.runForCurrentUser): then Row-Level Security shows only
   * the user's own memberships and roles (policies own_memberships, own_roles, own_role_permissions).
   */
  async listOfUser(tx: TenantTx, userId: string): Promise<MembershipOfUser[]> {
    const rows = await tx.membership.findMany({
      where: { userId },
      orderBy: { createdAt: 'asc' },
      select: {
        storeId: true,
        role: {
          select: {
            name: true,
            permissions: { select: { permissionKey: true }, orderBy: { permissionKey: 'asc' } },
          },
        },
      },
    });
    return rows.map((row) => ({
      storeId: row.storeId,
      roleName: row.role.name,
      // The keys come from the permissions table, which a test keeps equal to STORE_PERMISSIONS.
      permissions: row.role.permissions.map((p) => p.permissionKey as StorePermission),
    }));
  }
}

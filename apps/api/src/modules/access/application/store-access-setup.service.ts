import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { OWNER_ROLE_NAME, STAFF_PERMISSIONS, STAFF_ROLE_NAME } from '../domain/default-roles.js';
import { MembershipsRepository } from '../infrastructure/memberships.repository.js';
import { RolesRepository } from '../infrastructure/roles.repository.js';

@Injectable()
export class StoreAccessSetupService {
  constructor(
    private readonly roles: RolesRepository,
    private readonly memberships: MembershipsRepository,
  ) {}

  /**
   * Gives a brand-new store its Owner and Staff roles and makes `ownerId` its Owner.
   * `tx` must already be in that store (`TenantDb.runForNewStore` after `enterStore`).
   */
  async setUpNewStore(tx: TenantTx, storeId: string, ownerId: string): Promise<void> {
    const allStorePermissions = await this.roles.storePermissionKeys(tx);
    const owner = await this.roles.createRole(tx, {
      storeId,
      name: OWNER_ROLE_NAME,
      isSystem: true,
      permissionKeys: allStorePermissions,
    });
    // A new store has no roles yet, so its names cannot be taken.
    if (!owner) throw new Error('A new store already has an Owner role.');
    await this.roles.createRole(tx, {
      storeId,
      name: STAFF_ROLE_NAME,
      isSystem: false,
      permissionKeys: STAFF_PERMISSIONS,
    });
    await this.memberships.create(tx, { storeId, userId: ownerId, roleId: owner.id });
  }
}

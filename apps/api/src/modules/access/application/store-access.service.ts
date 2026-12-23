import { Injectable } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import type { StorePermission } from '../domain/permissions.js';
import { MembershipsRepository } from '../infrastructure/memberships.repository.js';

@Injectable()
export class StoreAccessService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly memberships: MembershipsRepository,
  ) {}

  /**
   * Checks the current user against `storeId`. On success the store becomes this request's store
   * (StoreContext), so everything after runs in exactly the store that was checked.
   * `permission: null` means any member of the store.
   */
  async enterStore(storeId: string, permission: StorePermission | null): Promise<boolean> {
    const userId = this.context.userId;
    if (!userId) return false;
    this.context.setStore(storeId);
    return this.tenantDb.run((tx) => this.memberships.hasAccess(tx, storeId, userId, permission));
  }
}

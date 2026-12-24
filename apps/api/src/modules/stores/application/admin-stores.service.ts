import { Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import { StoreAccessService } from '../../access/application/store-access.service.js';
import { AuditLog } from '../../audit/application/audit-log.service.js';
import { type StoreRecord, StoresRepository } from '../infrastructure/stores.repository.js';

export const ADMIN_PAGE_SIZE = 50;

export interface AdminStorePage {
  stores: (StoreRecord & { createdAt: Date })[];
  /** Pass as `?after=` for the next page; `null` on the last page. */
  nextCursor: string | null;
}

/**
 * StoreGrid staff looking at stores (R15). The platform guard has checked the permission; every
 * look is written to the audit log in the same transaction as the read.
 */
@Injectable()
export class AdminStoresService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly stores: StoresRepository,
    private readonly access: StoreAccessService,
    private readonly audit: AuditLog,
  ) {}

  /** Every store, a page at a time. `stores` has no RLS: names and addresses are public anyway. */
  async list(after?: string): Promise<AdminStorePage> {
    return this.tenantDb.runOnPlatform(async (tx) => {
      await this.audit.record(tx, 'admin.stores.list');
      // One extra row tells us whether another page exists, without a COUNT(*) of all stores.
      const rows = await this.stores.listPage(tx, { after, take: ADMIN_PAGE_SIZE + 1 });
      const stores = rows.slice(0, ADMIN_PAGE_SIZE);
      const hasMore = rows.length > ADMIN_PAGE_SIZE;
      return { stores, nextCursor: hasMore ? (stores.at(-1)?.id ?? null) : null };
    });
  }

  /**
   * One store, seen the way its own members see it: the store is set in the request context and
   * the store's data is read through Row-Level Security (no bypass exists, Step 4 section 6).
   */
  async get(storeId: string): Promise<StoreRecord & { memberCount: number }> {
    const store = await this.stores.findById(storeId);
    // Staff may know which stores exist (they can list them), so a plain 404 here.
    if (!store) throw new NotFoundException('Store not found.');

    this.context.setStore(storeId);
    return this.tenantDb.run(async (tx) => {
      await this.audit.record(tx, 'admin.store.read', { storeId });
      return { ...store, memberCount: await this.access.memberCount(tx) };
    });
  }
}

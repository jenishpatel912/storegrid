import { Injectable } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { StoreContext } from '../../../platform/database/store-context.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { AuditLogsRepository } from '../infrastructure/audit-logs.repository.js';

/** Every action worth a permanent record. A union, so a typo does not compile. */
export type AuditAction = 'admin.stores.list' | 'admin.store.read';

/**
 * "Who did what, when, in which store." Other modules call `record` inside the same transaction
 * as the action itself: if the entry cannot be written, the action fails too, so nothing happens
 * without a record (Step 4, section 6).
 */
@Injectable()
export class AuditLog {
  constructor(
    private readonly repository: AuditLogsRepository,
    private readonly context: StoreContext,
    private readonly cls: ClsService,
  ) {}

  async record(tx: TenantTx, action: AuditAction, details: { storeId?: string } = {}) {
    const actorUserId = this.context.userId;
    if (!actorUserId) throw new Error('An audit entry needs a signed-in user.');
    await this.repository.insert(tx, {
      actorUserId,
      action,
      storeId: details.storeId ?? null,
      // The request id links the entry to the API's log lines for the same request.
      metadata: { requestId: this.cls.getId() },
    });
  }
}

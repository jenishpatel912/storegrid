import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

/** Queries `memberships` (module rule 2). */
@Injectable()
export class MembershipsRepository {
  async create(
    tx: TenantTx,
    membership: { storeId: string; userId: string; roleId: string },
  ): Promise<void> {
    await tx.membership.create({ data: membership });
  }
}

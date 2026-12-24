import { Injectable } from '@nestjs/common';
import type { Prisma } from '../../../generated/prisma/client.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

/**
 * The only code that writes `audit_logs` (module rule 2). Insert only: the database refuses
 * UPDATE and DELETE from the API's login (Step 4, section 6), so an entry can never be erased.
 */
@Injectable()
export class AuditLogsRepository {
  async insert(
    tx: TenantTx,
    entry: {
      actorUserId: string;
      action: string;
      storeId: string | null;
      metadata: Prisma.InputJsonObject;
    },
  ): Promise<void> {
    await tx.auditLog.create({ data: entry });
  }
}

import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AuditLog } from './application/audit-log.service.js';
import { AuditLogsRepository } from './infrastructure/audit-logs.repository.js';

/** Owns `audit_logs`: the record of admin access (Step 8), and of other actions in later steps. */
@Module({
  imports: [DatabaseModule],
  providers: [AuditLog, AuditLogsRepository],
  exports: [AuditLog],
})
export class AuditModule {}

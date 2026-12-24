import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { AuditModule } from '../audit/audit.module.js';
import { AdminStoresController } from './api/admin-stores.controller.js';
import { AdminStoresService } from './application/admin-stores.service.js';
import { StoresController } from './api/stores.controller.js';
import { StoresService } from './application/stores.service.js';
import { StoresRepository } from './infrastructure/stores.repository.js';

/** Owns the `stores` table. Used by sign-up now; by the storefront and admins later. */
@Module({
  // AccessModule: the guards behind @RequirePermission and @RequirePlatformPermission.
  imports: [DatabaseModule, AccessModule, AuditModule],
  controllers: [StoresController, AdminStoresController],
  providers: [StoresService, AdminStoresService, StoresRepository],
  exports: [StoresService],
})
export class StoresModule {}

import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { StoresController } from './api/stores.controller.js';
import { StoresService } from './application/stores.service.js';
import { StoresRepository } from './infrastructure/stores.repository.js';

/** Owns the `stores` table. Used by sign-up now; by the storefront and admins later. */
@Module({
  // AccessModule: the store guard behind @RequirePermission.
  imports: [DatabaseModule, AccessModule],
  controllers: [StoresController],
  providers: [StoresService, StoresRepository],
  exports: [StoresService],
})
export class StoresModule {}

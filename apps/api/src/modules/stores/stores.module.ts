import { Module } from '@nestjs/common';
import { StoresService } from './application/stores.service.js';
import { StoresRepository } from './infrastructure/stores.repository.js';

/** Owns the `stores` table. Used by sign-up now; by the storefront and admins later. */
@Module({
  providers: [StoresService, StoresRepository],
  exports: [StoresService],
})
export class StoresModule {}

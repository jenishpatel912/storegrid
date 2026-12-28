import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { CartsController } from './api/carts.controller.js';
import { CartsService } from './application/carts.service.js';
import { CartsRepository } from './infrastructure/carts.repository.js';

/**
 * Owns `carts` and `cart_items` (Step 11). Reads products only through the catalog's exported
 * CartCatalogService. Exports nothing yet: checkout (Step 12) will ask in its own plan.
 */
@Module({
  imports: [DatabaseModule, CatalogModule, StoresModule],
  controllers: [CartsController],
  providers: [CartsService, CartsRepository],
})
export class CartModule {}

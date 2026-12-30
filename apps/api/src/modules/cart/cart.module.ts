import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { CartsController } from './api/carts.controller.js';
import { CartsService } from './application/carts.service.js';
import { CheckoutCartService } from './application/checkout-cart.service.js';
import { CartsRepository } from './infrastructure/carts.repository.js';

/**
 * Owns `carts` and `cart_items` (Step 11). Reads products only through the catalog's exported
 * CartCatalogService. Exports CheckoutCartService: lock, read and delete a cart (Step 12).
 */
@Module({
  imports: [DatabaseModule, CatalogModule, StoresModule],
  controllers: [CartsController],
  providers: [CartsService, CheckoutCartService, CartsRepository],
  exports: [CheckoutCartService],
})
export class CartModule {}

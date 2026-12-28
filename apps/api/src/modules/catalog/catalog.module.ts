import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { ProductsController } from './api/products.controller.js';
import { StorefrontProductsController } from './api/storefront-products.controller.js';
import { ProductsService } from './application/products.service.js';
import { StockService } from './application/stock.service.js';
import { StorefrontProductsService } from './application/storefront-products.service.js';
import { ProductsRepository } from './infrastructure/products.repository.js';

/**
 * Owns `products` and `product_variants` (Step 10). Exports nothing yet: the storefront and
 * checkout will ask for what they need in their own plans.
 */
@Module({
  // AccessModule: the guard behind @RequirePermission. StoresModule: the storefront finds its store.
  imports: [DatabaseModule, AccessModule, StoresModule],
  controllers: [ProductsController, StorefrontProductsController],
  providers: [ProductsService, StockService, StorefrontProductsService, ProductsRepository],
})
export class CatalogModule {}

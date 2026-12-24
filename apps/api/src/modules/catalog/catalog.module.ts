import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { ProductsController } from './api/products.controller.js';
import { ProductsService } from './application/products.service.js';
import { StockService } from './application/stock.service.js';
import { ProductsRepository } from './infrastructure/products.repository.js';

/**
 * Owns `products` and `product_variants` (Step 10). Exports nothing yet: the storefront and
 * checkout will ask for what they need in their own plans.
 */
@Module({
  // AccessModule: the guard behind @RequirePermission.
  imports: [DatabaseModule, AccessModule],
  controllers: [ProductsController],
  providers: [ProductsService, StockService, ProductsRepository],
})
export class CatalogModule {}

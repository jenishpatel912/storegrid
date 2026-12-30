import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { ProductsController } from './api/products.controller.js';
import { StorefrontProductsController } from './api/storefront-products.controller.js';
import { CartCatalogService } from './application/cart-catalog.service.js';
import { OrderStockService } from './application/order-stock.service.js';
import { ProductsService } from './application/products.service.js';
import { StockService } from './application/stock.service.js';
import { StorefrontProductsService } from './application/storefront-products.service.js';
import { ProductsRepository } from './infrastructure/products.repository.js';

/**
 * Owns `products` and `product_variants` (Step 10), and shows active ones to shoppers (Step 11).
 * Exports CartCatalogService (what the cart and checkout may know about variants) and
 * OrderStockService (checkout takes stock, Step 12).
 */
@Module({
  // AccessModule: the guard behind @RequirePermission. StoresModule: the storefront finds its store.
  imports: [DatabaseModule, AccessModule, StoresModule],
  controllers: [ProductsController, StorefrontProductsController],
  providers: [
    ProductsService,
    StockService,
    StorefrontProductsService,
    CartCatalogService,
    OrderStockService,
    ProductsRepository,
  ],
  exports: [CartCatalogService, OrderStockService],
})
export class CatalogModule {}

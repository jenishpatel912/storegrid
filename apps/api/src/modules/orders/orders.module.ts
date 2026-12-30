import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../platform/database/database.module.js';
import { AccessModule } from '../access/access.module.js';
import { CartModule } from '../cart/cart.module.js';
import { CatalogModule } from '../catalog/catalog.module.js';
import { StoresModule } from '../stores/stores.module.js';
import { CheckoutController } from './api/checkout.controller.js';
import { OrdersController } from './api/orders.controller.js';
import { CheckoutService } from './application/checkout.service.js';
import { OrdersService } from './application/orders.service.js';
import { OrdersRepository } from './infrastructure/orders.repository.js';

/**
 * Owns `orders` and `order_items` (Step 12): checkout for shoppers, the orders list for merchants
 * (AccessModule: the guard behind @RequirePermission). Checkout uses the cart, catalog and stores only
 * through what they export, passing its transaction along (module rule 2). Nothing imports this
 * module, so there are no cycles.
 */
@Module({
  imports: [DatabaseModule, AccessModule, StoresModule, CartModule, CatalogModule],
  controllers: [CheckoutController, OrdersController],
  providers: [CheckoutService, OrdersService, OrdersRepository],
})
export class OrdersModule {}

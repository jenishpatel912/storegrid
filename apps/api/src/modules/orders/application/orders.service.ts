import { Injectable, NotFoundException } from '@nestjs/common';
import type { OrderStatus } from '../../../generated/prisma/enums.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import {
  type OrderRecord,
  OrdersRepository,
  type OrderSummary,
} from '../infrastructure/orders.repository.js';

export const ORDER_PAGE_SIZE = 50;

export interface OrderPage {
  orders: OrderSummary[];
  /** Pass as `?after=` for the next page; `null` on the last page. */
  nextCursor: string | null;
}

/**
 * The merchant's view of the store's orders (R12). The store comes from the route's guard
 * (`/stores/:storeId/...`), so a member of one store can never ask about another store's orders.
 */
@Injectable()
export class OrdersService {
  constructor(
    private readonly context: StoreContext,
    private readonly tenantDb: TenantDb,
    private readonly orders: OrdersRepository,
  ) {}

  list(query: { after?: string; status?: OrderStatus }): Promise<OrderPage> {
    const storeId = this.context.requireStoreId();
    return this.tenantDb.run(async (tx) => {
      // One extra row tells us whether another page exists, without counting everything.
      const rows = await this.orders.listPage(tx, storeId, { ...query, take: ORDER_PAGE_SIZE + 1 });
      const orders = rows.slice(0, ORDER_PAGE_SIZE);
      const hasMore = rows.length > ORDER_PAGE_SIZE;
      return { orders, nextCursor: hasMore ? (orders.at(-1)?.id ?? null) : null };
    });
  }

  async get(orderId: string): Promise<OrderRecord> {
    const storeId = this.context.requireStoreId();
    const order = await this.tenantDb.run((tx) => this.orders.findById(tx, storeId, orderId));
    // Another store's order looks exactly like one that does not exist.
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }
}

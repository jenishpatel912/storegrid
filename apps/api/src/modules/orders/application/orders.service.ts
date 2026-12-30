import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { OrderStatus } from '../../../generated/prisma/enums.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import { OrderStockService } from '../../catalog/application/order-stock.service.js';
import { checkStatusMove, refusedMoveMessage } from '../domain/order-status.js';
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
    private readonly stock: OrderStockService,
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

  get(orderId: string): Promise<OrderRecord> {
    const storeId = this.context.requireStoreId();
    return this.tenantDb.run((tx) => this.mustFind(tx, storeId, orderId));
  }

  /**
   * Ship, deliver or cancel (R13). The move is a compare-and-set on the status: of two changes at
   * the same moment, exactly one makes its move; the other reads the order again and is judged
   * against the new status (the same status → 200, a refused move → 409). A cancel puts the stock
   * back in the same transaction, and only the call that won the compare-and-set gets there, so
   * the stock comes back exactly once.
   */
  changeStatus(orderId: string, to: OrderStatus): Promise<OrderRecord> {
    const storeId = this.context.requireStoreId();
    const where = { storeId, id: orderId };
    return this.tenantDb.run(async (tx) => {
      // Statuses only move forward, so losing a race can happen at most once per step.
      for (;;) {
        const order = await this.mustFind(tx, storeId, orderId);
        const move = checkStatusMove(order.status, to);
        if (move === 'same') return order;
        if (move === 'refused') throw new ConflictException(refusedMoveMessage(order.status, to));

        if (!(await this.orders.setStatus(tx, where, { from: order.status, to }))) continue;
        if (to === 'cancelled') await this.stock.putBack(tx, storeId, order.items);
        return this.mustFind(tx, storeId, orderId);
      }
    });
  }

  private async mustFind(tx: TenantTx, storeId: string, orderId: string): Promise<OrderRecord> {
    const order = await this.orders.findById(tx, storeId, orderId);
    // Another store's order looks exactly like one that does not exist.
    if (!order) throw new NotFoundException('Order not found.');
    return order;
  }
}

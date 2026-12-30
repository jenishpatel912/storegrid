import { Injectable } from '@nestjs/common';
import type { OrderStatus } from '../../../generated/prisma/client.js';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { ShippingAddress } from '../api/order.schemas.js';

export interface OrderItemRecord {
  variantId: string;
  productTitle: string;
  variantTitle: string;
  sku: string;
  unitPriceCents: number;
  quantity: number;
}

export interface OrderRecord {
  id: string;
  orderNumber: number;
  status: OrderStatus;
  customerEmail: string;
  shippingAddress: ShippingAddress;
  currency: string;
  totalCents: number;
  cartId: string;
  createdAt: Date;
  updatedAt: Date;
  items: OrderItemRecord[];
}

/** One row of the dashboard's orders table (R12). */
export interface OrderSummary {
  id: string;
  orderNumber: number;
  status: OrderStatus;
  customerEmail: string;
  totalCents: number;
  currency: string;
  /** Units, not lines: two mugs and a cap is 3. */
  itemCount: number;
  createdAt: Date;
}

export interface NewOrder {
  storeId: string;
  cartId: string;
  idempotencyKey: string;
  orderNumber: number;
  customerEmail: string;
  shippingAddress: ShippingAddress;
  currency: string;
  totalCents: number;
  items: OrderItemRecord[];
}

const ITEM_FIELDS = {
  variantId: true,
  productTitle: true,
  variantTitle: true,
  sku: true,
  unitPriceCents: true,
  quantity: true,
} as const;

const ORDER_FIELDS = {
  id: true,
  orderNumber: true,
  status: true,
  customerEmail: true,
  shippingAddress: true,
  currency: true,
  totalCents: true,
  cartId: true,
  createdAt: true,
  updatedAt: true,
  // Item ids are UUIDv7: id order is the order they were inserted in.
  items: { select: ITEM_FIELDS, orderBy: { id: 'asc' } },
} as const;

/**
 * Queries `orders` and `order_items` (module rule 2). `tx` must be in the store (TenantDb.run);
 * the queries also filter by store (two layers).
 */
@Injectable()
export class OrdersRepository {
  async findByKey(
    tx: TenantTx,
    storeId: string,
    idempotencyKey: string,
  ): Promise<OrderRecord | null> {
    const row = await tx.order.findUnique({
      where: { storeId_idempotencyKey: { storeId, idempotencyKey } },
      select: ORDER_FIELDS,
    });
    return row && toRecord(row);
  }

  async findById(tx: TenantTx, storeId: string, id: string): Promise<OrderRecord | null> {
    const row = await tx.order.findUnique({
      where: { storeId_id: { storeId, id } },
      select: ORDER_FIELDS,
    });
    return row && toRecord(row);
  }

  /**
   * Compare-and-set: moves the order to `to` only if it is still `from`. True if this call made the
   * move. The UPDATE locks the row, so a second change at the same moment waits, then finds the
   * status changed and moves nothing (false).
   */
  async setStatus(
    tx: TenantTx,
    where: { storeId: string; id: string },
    move: { from: OrderStatus; to: OrderStatus },
  ): Promise<boolean> {
    const { count } = await tx.order.updateMany({
      where: { ...where, status: move.from },
      data: { status: move.to },
    });
    return count === 1;
  }

  /** Newest first. Ids are UUIDv7, so id order is time order, and the id is a stable cursor. */
  async listPage(
    tx: TenantTx,
    storeId: string,
    page: { after?: string; status?: OrderStatus; take: number },
  ): Promise<OrderSummary[]> {
    const orders = await tx.order.findMany({
      where: {
        storeId,
        ...(page.status && { status: page.status }),
        ...(page.after && { id: { lt: page.after } }),
      },
      orderBy: { id: 'desc' },
      take: page.take,
      select: {
        id: true,
        orderNumber: true,
        status: true,
        customerEmail: true,
        totalCents: true,
        currency: true,
        createdAt: true,
      },
    });
    if (orders.length === 0) return [];

    // One grouped query for the whole page, not one query per order.
    const units = await tx.orderItem.groupBy({
      by: ['orderId'],
      where: { storeId, orderId: { in: orders.map((o) => o.id) } },
      _sum: { quantity: true },
    });
    const byOrder = new Map(units.map((u) => [u.orderId, u._sum.quantity ?? 0]));
    return orders.map((o) => ({ ...o, itemCount: byOrder.get(o.id) ?? 0 }));
  }

  /**
   * The order and its lines, or `'key_used'` if another order took this Idempotency-Key at the
   * same moment (the unique index decides). After `'key_used'` the transaction is unusable
   * (Postgres stops a transaction at its first error), so the caller must end it by throwing.
   */
  async insert(tx: TenantTx, order: NewOrder): Promise<OrderRecord | 'key_used'> {
    const { items, storeId, idempotencyKey, ...fields } = order;
    let created: { id: string; status: OrderStatus; createdAt: Date; updatedAt: Date };
    try {
      created = await tx.order.create({
        data: { storeId, idempotencyKey, ...fields },
        select: { id: true, status: true, createdAt: true, updatedAt: true },
      });
    } catch (error) {
      if (uniqueViolation(error) === 'orders_store_id_idempotency_key_key') return 'key_used';
      throw error;
    }
    await tx.orderItem.createMany({
      data: items.map((item) => ({ ...item, storeId, orderId: created.id })),
    });
    // Built from what we just wrote, not read back: checkout holds the store's order-number lock
    // here, and each extra query would make every other checkout in the store wait longer.
    return { ...fields, ...created, items };
  }
}

/** `shipping_address` is jsonb, typed by Prisma as any JSON; we only ever write a ShippingAddress. */
function toRecord<T extends { shippingAddress: unknown }>(
  row: T,
): Omit<T, 'shippingAddress'> & { shippingAddress: ShippingAddress } {
  return { ...row, shippingAddress: row.shippingAddress as ShippingAddress };
}

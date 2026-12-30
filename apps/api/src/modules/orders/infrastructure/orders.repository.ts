import { Injectable } from '@nestjs/common';
import type { OrderStatus } from '../../../generated/prisma/client.js';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import type { ShippingAddress } from '../api/order.schemas.js';

export interface OrderItemRecord {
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
  items: OrderItemRecord[];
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
  items: (OrderItemRecord & { variantId: string })[];
}

const ITEM_FIELDS = {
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

  /**
   * The order and its lines, or `'key_used'` if another order took this Idempotency-Key at the
   * same moment (the unique index decides). After `'key_used'` the transaction is unusable
   * (Postgres stops a transaction at its first error), so the caller must end it by throwing.
   */
  async insert(tx: TenantTx, order: NewOrder): Promise<OrderRecord | 'key_used'> {
    const { items, storeId, idempotencyKey, ...fields } = order;
    let created: { id: string; status: OrderStatus; createdAt: Date };
    try {
      created = await tx.order.create({
        data: { storeId, idempotencyKey, ...fields },
        select: { id: true, status: true, createdAt: true },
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
    return {
      ...fields,
      ...created,
      items: items.map(({ variantId: _variantId, ...item }) => item),
    };
  }
}

/** `shipping_address` is jsonb, typed by Prisma as any JSON; we only ever write a ShippingAddress. */
function toRecord<T extends { shippingAddress: unknown }>(
  row: T,
): Omit<T, 'shippingAddress'> & { shippingAddress: ShippingAddress } {
  return { ...row, shippingAddress: row.shippingAddress as ShippingAddress };
}

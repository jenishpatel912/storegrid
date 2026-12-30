import { Body, Controller, Get, Param, Patch, Query } from '@nestjs/common';
import { RequirePermission } from '../../access/api/store-access.decorators.js';
import { OrdersService } from '../application/orders.service.js';
import type { OrderRecord, OrderSummary } from '../infrastructure/orders.repository.js';
import {
  type ChangeStatusInput,
  changeStatusSchema,
  inFieldOrder,
  type ListOrdersQuery,
  listOrdersQuerySchema,
  orderIdSchema,
} from './order.schemas.js';

/** The merchant dashboard's orders. The store guard checks :storeId and the permission. */
@Controller('stores/:storeId/orders')
export class OrdersController {
  constructor(private readonly orders: OrdersService) {}

  @Get()
  @RequirePermission('orders:read')
  async list(@Query({ schema: listOrdersQuerySchema }) query: ListOrdersQuery) {
    const page = await this.orders.list(query);
    return { orders: page.orders.map(toSummaryView), nextCursor: page.nextCursor };
  }

  @Get(':orderId')
  @RequirePermission('orders:read')
  async get(@Param('orderId', { schema: orderIdSchema }) orderId: string) {
    return toView(await this.orders.get(orderId));
  }

  /** 200 with the order, also when it already had that status (nothing changes then). */
  @Patch(':orderId')
  @RequirePermission('orders:write')
  async changeStatus(
    @Param('orderId', { schema: orderIdSchema }) orderId: string,
    @Body({ schema: changeStatusSchema }) body: ChangeStatusInput,
  ) {
    return toView(await this.orders.changeStatus(orderId, body.status));
  }
}

/**
 * Fields picked one by one, so a column added later is never sent by accident. The merchant sees
 * the SKU (to pack the box) and the variant id (to open the product); never the cart id or the
 * Idempotency-Key, which only checkout needs.
 */
function toView(o: OrderRecord) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    status: o.status,
    customerEmail: o.customerEmail,
    shippingAddress: inFieldOrder(o.shippingAddress),
    currency: o.currency,
    items: o.items.map((i) => ({
      variantId: i.variantId,
      productTitle: i.productTitle,
      variantTitle: i.variantTitle,
      sku: i.sku,
      unitPriceCents: i.unitPriceCents,
      quantity: i.quantity,
      lineTotalCents: i.unitPriceCents * i.quantity,
    })),
    totalCents: o.totalCents,
    createdAt: o.createdAt.toISOString(),
    updatedAt: o.updatedAt.toISOString(),
  };
}

function toSummaryView(o: OrderSummary) {
  return {
    id: o.id,
    orderNumber: o.orderNumber,
    status: o.status,
    customerEmail: o.customerEmail,
    totalCents: o.totalCents,
    currency: o.currency,
    itemCount: o.itemCount,
    createdAt: o.createdAt.toISOString(),
  };
}

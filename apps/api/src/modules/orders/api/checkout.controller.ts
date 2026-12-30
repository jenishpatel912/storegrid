import { Body, Controller, Headers, Param, Post, Res } from '@nestjs/common';
import type { Response } from 'express';
import { Public } from '../../../common/public.decorator.js';
import { RequestValidationException } from '../../../common/validation.pipe.js';
import { cartIdSchema } from '../../cart/api/cart.schemas.js';
import { storefrontSlugSchema } from '../../stores/api/storefront.schemas.js';
import { CheckoutService } from '../application/checkout.service.js';
import type { OrderRecord } from '../infrastructure/orders.repository.js';
import {
  type CheckoutInput,
  checkoutSchema,
  idempotencyKeySchema,
  type ShippingAddress,
} from './order.schemas.js';

/**
 * "Pay" (R11). Public, like the rest of the cart: the cart id in the path is the shopper's key.
 * The Idempotency-Key header makes a retry safe: the same key and cart give the same order back.
 */
@Controller('storefront/:storeSlug/carts')
export class CheckoutController {
  constructor(private readonly checkoutService: CheckoutService) {}

  /** 201 with the confirmation, also for a replay (then with `Idempotent-Replayed: true`). */
  @Post(':cartId/checkout')
  @Public()
  async checkout(
    @Param('storeSlug', { schema: storefrontSlugSchema }) storeSlug: string,
    @Param('cartId', { schema: cartIdSchema }) cartId: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body({ schema: checkoutSchema }) body: CheckoutInput,
    @Res({ passthrough: true }) res: Response,
  ) {
    // Nest's pipes do not run on headers, so this one is checked here, with the same 400 shape.
    const parsed = idempotencyKeySchema.safeParse(key);
    if (!parsed.success) {
      throw new RequestValidationException([
        {
          in: 'header',
          field: 'Idempotency-Key',
          message: key === undefined ? 'Required.' : 'Must be a UUID.',
        },
      ]);
    }
    const { order, replayed } = await this.checkoutService.checkout(
      storeSlug,
      cartId,
      parsed.data,
      body,
    );
    if (replayed) res.setHeader('Idempotent-Replayed', 'true');
    return toConfirmation(order);
  }
}

/** What the shopper sees: no SKU (internal) and no cart id. */
function toConfirmation(order: OrderRecord) {
  return {
    orderNumber: order.orderNumber,
    status: order.status,
    email: order.customerEmail,
    shippingAddress: inFieldOrder(order.shippingAddress),
    currency: order.currency,
    items: order.items.map((i) => ({
      productTitle: i.productTitle,
      variantTitle: i.variantTitle,
      unitPriceCents: i.unitPriceCents,
      quantity: i.quantity,
      lineTotalCents: i.unitPriceCents * i.quantity,
    })),
    totalCents: order.totalCents,
    createdAt: order.createdAt,
  };
}

/**
 * The address with its fields always in this order. Postgres's jsonb keeps keys in its own order, so
 * without this a replay (read back from the database) would list them differently from the first
 * answer (built from the request).
 */
function inFieldOrder(a: ShippingAddress): ShippingAddress {
  const { name, line1, line2, city, region, postalCode, country } = a;
  return { name, line1, line2, city, region, postalCode, country };
}

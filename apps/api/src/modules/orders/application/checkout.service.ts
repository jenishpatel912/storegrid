import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import { CheckoutCartService } from '../../cart/application/checkout-cart.service.js';
import { CartCatalogService } from '../../catalog/application/cart-catalog.service.js';
import { OrderStockService } from '../../catalog/application/order-stock.service.js';
import { StoresService } from '../../stores/application/stores.service.js';
import type { CheckoutInput } from '../api/order.schemas.js';
import { type CheckoutProblem, checkCheckout } from '../domain/checkout.js';
import { type OrderRecord, OrdersRepository } from '../infrastructure/orders.repository.js';

const PROBLEMS: Record<CheckoutProblem, string> = {
  empty: 'Your cart is empty.',
  items_changed: 'Some items in your cart changed. Review your cart.',
  too_large: 'This order is too large.',
  total_changed: 'The total changed. Review your cart.',
};

/**
 * Checkout (R11): a cart becomes an order, in ONE transaction. Either every step happens, or
 * none does: a sold-out line undoes the stock already taken, the order number and the cart delete.
 * Public: the cart id is the shopper's key (Step 11). The steps are numbered as in the Step 12 plan.
 */
@Injectable()
export class CheckoutService {
  constructor(
    private readonly stores: StoresService,
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly carts: CheckoutCartService,
    private readonly catalog: CartCatalogService,
    private readonly stock: OrderStockService,
    private readonly orders: OrdersRepository,
  ) {}

  /** `replayed`: this "Pay" already succeeded before, and this is that same order again. */
  async checkout(
    storeSlug: string,
    cartId: string,
    idempotencyKey: string,
    input: CheckoutInput,
  ): Promise<{ order: OrderRecord; replayed: boolean }> {
    const store = await this.stores.findBySlug(storeSlug); // 404 "Store not found."
    this.context.setStore(store.id);

    return this.tenantDb.run(async (tx) => {
      // 1. Lock the cart. A second "Pay" for this cart waits here until the first one commits.
      if (!(await this.carts.lock(tx, store.id, cartId))) {
        // No cart: either it was bought by this same "Pay" before (a replay), or it never existed.
        const done = await this.orders.findByKey(tx, store.id, idempotencyKey);
        if (done?.cartId === cartId) return { order: done, replayed: true };
        throw new NotFoundException('Cart not found.');
      }

      // 2. The cart still exists, so an order with this key came from another cart: a website bug.
      if (await this.orders.findByKey(tx, store.id, idempotencyKey)) throw keyUsed();

      // 3. Read the lines with today's titles, prices and stock (same transaction).
      const lines = await this.carts.lines(tx, store.id, cartId);
      const variants = await this.catalog.variants(
        tx,
        store.id,
        lines.map((l) => l.variantId),
      );

      // 4. The rules. A friendly first check: stock can still sell out before step 5.
      const check = checkCheckout(
        lines.map((l) => ({ quantity: l.quantity, variant: variants.get(l.variantId) })),
        input.expectedTotalCents,
      );
      if (!check.ok) throw new ConflictException(PROBLEMS[check.problem]);

      // 5. Take the stock: the real guard against overselling. Throwing undoes earlier lines too.
      if ((await this.stock.take(tx, store.id, lines)) !== null) {
        throw new ConflictException(PROBLEMS.items_changed);
      }

      // 6. It is bought.
      await this.carts.delete(tx, store.id, cartId);

      // 7. Last, so the store row (shared by every checkout in this store) is locked briefly.
      const orderNumber = await this.stores.nextOrderNumber(tx, store.id);

      // 8. The order: a copy of the past (titles, SKU and prices as they are now).
      const items = lines
        .flatMap((line) => {
          const v = variants.get(line.variantId);
          if (!v) return []; // Not possible: step 4 refused a missing variant.
          return [
            {
              variantId: v.variantId,
              productTitle: v.productTitle,
              variantTitle: v.variantTitle,
              sku: v.sku,
              unitPriceCents: v.priceCents,
              quantity: line.quantity,
            },
          ];
        })
        // The cart's order, so the confirmation reads like the cart did.
        .sort(
          (a, b) =>
            a.productTitle.localeCompare(b.productTitle) ||
            a.variantTitle.localeCompare(b.variantTitle),
        );
      const order = await this.orders.insert(tx, {
        storeId: store.id,
        cartId,
        idempotencyKey,
        orderNumber,
        customerEmail: input.email,
        shippingAddress: input.shippingAddress,
        currency: store.currency,
        totalCents: check.totalCents,
        items,
      });
      // Another cart's checkout took this key at the same moment (the unique index decided).
      if (order === 'key_used') throw keyUsed();
      return { order, replayed: false };
    });
  }
}

function keyUsed(): UnprocessableEntityException {
  return new UnprocessableEntityException(
    'This Idempotency-Key was already used for another order.',
  );
}

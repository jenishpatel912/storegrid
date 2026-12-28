import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import { CartCatalogService } from '../../catalog/application/cart-catalog.service.js';
import { StoresService } from '../../stores/application/stores.service.js';
import type { StoreRecord } from '../../stores/infrastructure/stores.repository.js';
import type { AddToCartInput } from '../api/cart.schemas.js';
import {
  cartTotal,
  type LineStatus,
  lineStatus,
  MAX_LINES,
  MAX_QUANTITY,
} from '../domain/cart-line.js';
import { CartsRepository } from '../infrastructure/carts.repository.js';

export interface CartView {
  id: string;
  currency: string;
  items: {
    variantId: string;
    productTitle: string;
    productSlug: string;
    variantTitle: string;
    priceCents: number;
    quantity: number;
    lineTotalCents: number;
    status: LineStatus;
  }[];
  totalCents: number;
}

/**
 * A shopper's cart (R10). Public: whoever has the cart id may use the cart (the id is a random
 * UUIDv4, see the Step 11 plan). Every recipe answers with the whole cart, as it is now.
 */
@Injectable()
export class CartsService {
  constructor(
    private readonly stores: StoresService,
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly carts: CartsRepository,
    private readonly catalog: CartCatalogService,
  ) {}

  /** A cart is born with its first item: if the item is refused, no cart is left behind. */
  create(storeSlug: string, input: AddToCartInput): Promise<CartView> {
    return this.inStore(storeSlug, async (tx, store) => {
      const cartId = await this.carts.create(tx, store.id);
      await this.addTo(tx, store.id, cartId, input);
      return this.view(tx, store, cartId);
    });
  }

  get(storeSlug: string, cartId: string): Promise<CartView> {
    return this.inStore(storeSlug, async (tx, store) => {
      if (!(await this.carts.exists(tx, store.id, cartId))) throw cartNotFound();
      return this.view(tx, store, cartId);
    });
  }

  /** "Add to cart": adds to what is there (twice 1 = 2). */
  add(storeSlug: string, cartId: string, input: AddToCartInput): Promise<CartView> {
    return this.inStore(storeSlug, async (tx, store) => {
      if (!(await this.carts.lock(tx, store.id, cartId))) throw cartNotFound();
      await this.addTo(tx, store.id, cartId, input);
      return this.view(tx, store, cartId);
    });
  }

  /**
   * The quantity box: sets the number (setting the same number twice changes nothing). Lowering
   * is how a shopper fixes a "not enough stock" line, so the check is simply "no more than in
   * stock now"; a line that became unavailable can only be removed.
   */
  setQuantity(
    storeSlug: string,
    cartId: string,
    variantId: string,
    quantity: number,
  ): Promise<CartView> {
    return this.inStore(storeSlug, async (tx, store) => {
      if (!(await this.carts.lock(tx, store.id, cartId))) throw cartNotFound();
      const variant = (await this.catalog.variants(tx, store.id, [variantId])).get(variantId);
      const inCart = (await this.carts.lines(tx, store.id, cartId)).some(
        (l) => l.variantId === variantId,
      );
      if (!variant || !inCart) throw itemNotInCart();
      if (!variant.buyable) throw new ConflictException('This product is not available.');
      if (quantity > variant.stockQuantity) {
        throw new ConflictException(`Only ${variant.stockQuantity} available.`);
      }
      await this.carts.setQuantity(tx, { storeId: store.id, cartId, variantId, quantity });
      return this.view(tx, store, cartId);
    });
  }

  /** Removing the last line leaves an empty cart: the website keeps using the same id. */
  remove(storeSlug: string, cartId: string, variantId: string): Promise<CartView> {
    return this.inStore(storeSlug, async (tx, store) => {
      if (!(await this.carts.lock(tx, store.id, cartId))) throw cartNotFound();
      const removed = await this.carts.remove(tx, { storeId: store.id, cartId, variantId });
      if (removed === 0) throw itemNotInCart();
      return this.view(tx, store, cartId);
    });
  }

  /**
   * The checks, then one INSERT … ON CONFLICT. The cart row is locked (or brand new), so the
   * lines read here stay true until we commit. The stock check is only friendly: stock can sell
   * out after this, so checkout (Step 12) checks again, for real.
   */
  private async addTo(tx: TenantTx, storeId: string, cartId: string, input: AddToCartInput) {
    const variant = (await this.catalog.variants(tx, storeId, [input.variantId])).get(
      input.variantId,
    );
    if (!variant) throw new NotFoundException('Product not found.');
    if (!variant.buyable || variant.stockQuantity === 0) {
      throw new ConflictException('This product is not available.');
    }

    const lines = await this.carts.lines(tx, storeId, cartId);
    const inCart = lines.find((l) => l.variantId === input.variantId)?.quantity ?? 0;
    if (inCart === 0 && lines.length >= MAX_LINES) {
      throw new ConflictException(`A cart holds at most ${MAX_LINES} different items.`);
    }
    const wanted = inCart + input.quantity;
    if (wanted > MAX_QUANTITY) {
      throw new ConflictException(`At most ${MAX_QUANTITY} of one item.`);
    }
    if (wanted > variant.stockQuantity) {
      throw new ConflictException(`Only ${variant.stockQuantity} available.`);
    }
    await this.carts.add(tx, { storeId, cartId, ...input });
  }

  /** The lines with today's titles, prices and status (R10: the cart stores no prices). */
  private async view(tx: TenantTx, store: StoreRecord, cartId: string): Promise<CartView> {
    const lines = await this.carts.lines(tx, store.id, cartId);
    const variants = await this.catalog.variants(
      tx,
      store.id,
      lines.map((l) => l.variantId),
    );
    const items = lines
      .flatMap((line) => {
        // Always found: a deleted variant takes its cart lines with it (CASCADE).
        const v = variants.get(line.variantId);
        if (!v) return [];
        return [
          {
            variantId: v.variantId,
            productTitle: v.productTitle,
            productSlug: v.productSlug,
            variantTitle: v.variantTitle,
            priceCents: v.priceCents,
            quantity: line.quantity,
            lineTotalCents: v.priceCents * line.quantity,
            status: lineStatus({ ...v, quantity: line.quantity }),
          },
        ];
      })
      // A cart line has no "added at"; a stable order the shopper can read.
      .sort(
        (a, b) =>
          a.productTitle.localeCompare(b.productTitle) ||
          a.variantTitle.localeCompare(b.variantTitle),
      );
    return { id: cartId, currency: store.currency, items, totalCents: cartTotal(items) };
  }

  /** As in the storefront's products: find the store by its URL name, then work inside it. */
  private async inStore<T>(
    storeSlug: string,
    fn: (tx: TenantTx, store: StoreRecord) => Promise<T>,
  ): Promise<T> {
    const store = await this.stores.findBySlug(storeSlug); // 404 "Store not found."
    this.context.setStore(store.id);
    return this.tenantDb.run((tx) => fn(tx, store));
  }
}

function itemNotInCart(): NotFoundException {
  return new NotFoundException('This item is not in the cart.');
}

function cartNotFound(): NotFoundException {
  return new NotFoundException('Cart not found.');
}

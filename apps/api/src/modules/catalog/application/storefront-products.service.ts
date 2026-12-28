import { Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import { StoresService } from '../../stores/application/stores.service.js';
import {
  type ProductRecord,
  type ProductSummary,
  ProductsRepository,
} from '../infrastructure/products.repository.js';

/** A page of a grid with 2, 3, 4 or 6 columns. */
export const STOREFRONT_PAGE_SIZE = 24;

export interface StorefrontPage {
  products: ProductSummary[];
  nextCursor: string | null;
}

/**
 * Products as shoppers see them (R9): only `active` ones. Public, so there is no guard: each
 * method finds the store from its URL name itself, then works inside that store (RLS included).
 */
@Injectable()
export class StorefrontProductsService {
  constructor(
    private readonly stores: StoresService,
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly products: ProductsRepository,
  ) {}

  list(storeSlug: string, after?: string): Promise<StorefrontPage> {
    return this.inStore(storeSlug, async (tx, storeId) => {
      const rows = await this.products.listPage(tx, storeId, {
        status: 'active',
        after,
        take: STOREFRONT_PAGE_SIZE + 1,
      });
      const products = rows.slice(0, STOREFRONT_PAGE_SIZE);
      const hasMore = rows.length > STOREFRONT_PAGE_SIZE;
      return { products, nextCursor: hasMore ? (products.at(-1)?.id ?? null) : null };
    });
  }

  get(storeSlug: string, productSlug: string): Promise<ProductRecord> {
    return this.inStore(storeSlug, async (tx, storeId) => {
      const product = await this.products.findActiveBySlug(tx, storeId, productSlug);
      // A draft answers like a product that does not exist: a 403 would say it does.
      if (!product) throw new NotFoundException('Product not found.');
      return product;
    });
  }

  /** Express: `const store = await findBySlug(slug); await db.inStore(store.id, fn)`. */
  private async inStore<T>(
    storeSlug: string,
    fn: (tx: TenantTx, storeId: string) => Promise<T>,
  ): Promise<T> {
    const store = await this.stores.findBySlug(storeSlug); // 404 "Store not found."
    this.context.setStore(store.id);
    return this.tenantDb.run((tx) => fn(tx, store.id));
  }
}

import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { ProductsRepository } from '../infrastructure/products.repository.js';

/**
 * What a cart (and checkout) needs to know about one variant, read fresh each time (R10: current
 * prices).
 */
export interface CartVariant {
  variantId: string;
  productTitle: string;
  productSlug: string;
  variantTitle: string;
  /** Internal: copied into an order for the merchant (Step 12); shoppers never see it. */
  sku: string;
  priceCents: number;
  /** Only for the cart's checks and its line status; the cart never sends the number. */
  stockQuantity: number;
  /** The product is `active`: a shopper may buy it. */
  buyable: boolean;
}

/**
 * The catalog, as the cart sees it (exported). A building block: it runs in the caller's
 * transaction, which is already in the store, so the cart reads products without querying
 * their tables itself (module rule 2).
 */
@Injectable()
export class CartCatalogService {
  constructor(private readonly products: ProductsRepository) {}

  /** By variant id; ids that are unknown in this store are missing from the map. */
  async variants(tx: TenantTx, storeId: string, ids: string[]): Promise<Map<string, CartVariant>> {
    const rows = await this.products.variantsWithProduct(tx, storeId, ids);
    return new Map(
      rows.map((v) => [
        v.id,
        {
          variantId: v.id,
          productTitle: v.product.title,
          productSlug: v.product.slug,
          variantTitle: v.title,
          sku: v.sku,
          priceCents: v.priceCents,
          stockQuantity: v.stockQuantity,
          buyable: v.product.status === 'active',
        },
      ]),
    );
  }
}

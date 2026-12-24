import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb } from '../../../platform/database/tenant-db.js';
import { MAX_STOCK } from '../api/product.schemas.js';
import { ProductsRepository } from '../infrastructure/products.repository.js';

export interface StockLevel {
  variantId: string;
  stockQuantity: number;
}

/**
 * Stock (R7). Kept apart from the product's version on purpose: every sale will change stock
 * (Step 12), and a merchant fixing a typo must not get "changed by someone else" after each sale.
 */
@Injectable()
export class StockService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly products: ProductsRepository,
  ) {}

  /** Adds `change` (negative: removes). Answers with the new stock, others' changes included. */
  adjust(productId: string, variantId: string, change: number): Promise<StockLevel> {
    const storeId = this.context.requireStoreId();
    const variant = { storeId, productId, id: variantId };
    return this.tenantDb.run(async (tx) => {
      const stock = await this.products.adjustStock(tx, variant, change, MAX_STOCK);
      if (stock !== null) return { variantId, stockQuantity: stock };

      // Nothing changed: say why.
      const current = await this.products.stockOf(tx, variant);
      if (current === null) throw new NotFoundException('Variant not found.');
      if (current + change < 0) throw new ConflictException(`Only ${current} in stock.`);
      throw new ConflictException(`At most ${MAX_STOCK} can be in stock.`);
    });
  }
}

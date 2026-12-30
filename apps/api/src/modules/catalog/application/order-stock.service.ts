import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { ProductsRepository } from '../infrastructure/products.repository.js';

export interface StockLine {
  variantId: string;
  quantity: number;
}

/**
 * Stock, as orders see it (exported). A building block: it runs in the caller's transaction, so
 * if any later step of checkout fails, the stock taken here comes back by rollback.
 */
@Injectable()
export class OrderStockService {
  constructor(private readonly products: ProductsRepository) {}

  /**
   * Takes the stock for every line, or tells which line could not be taken (sold out in the
   * meantime, or archived). After a failure the caller must end the transaction (throw): earlier
   * lines were already taken in it.
   *
   * Lines go in variant-id order. Each UPDATE locks its row until commit; if every checkout locks
   * rows in the same order, two checkouts of mug + cap and cap + mug wait for each other instead
   * of each holding one row and waiting forever for the other (a deadlock).
   */
  async take(tx: TenantTx, storeId: string, lines: StockLine[]): Promise<string | null> {
    const inLockOrder = [...lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1));
    for (const line of inLockOrder) {
      const taken = await this.products.takeStock(
        tx,
        { storeId, id: line.variantId },
        line.quantity,
      );
      if (!taken) return line.variantId;
    }
    return null;
  }
}

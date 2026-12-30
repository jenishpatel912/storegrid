import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { ProductsRepository } from '../infrastructure/products.repository.js';

export interface StockLine {
  variantId: string;
  quantity: number;
}

/** Every stock change for orders locks rows in this one order (see `take`). */
const inLockOrder = (lines: StockLine[]) =>
  [...lines].sort((a, b) => (a.variantId < b.variantId ? -1 : 1));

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
    for (const line of inLockOrder(lines)) {
      const taken = await this.products.takeStock(
        tx,
        { storeId, id: line.variantId },
        line.quantity,
      );
      if (!taken) return line.variantId;
    }
    return null;
  }

  /**
   * Gives a cancelled order's stock back, in the same lock order as `take`, so a cancel and a
   * checkout of the same variants never deadlock. An ordered variant cannot be deleted (the
   * foreign key refuses), so a missing one is a bug, not a client error.
   */
  async putBack(tx: TenantTx, storeId: string, lines: StockLine[]): Promise<void> {
    for (const line of inLockOrder(lines)) {
      const done = await this.products.putBackStock(
        tx,
        { storeId, id: line.variantId },
        line.quantity,
      );
      if (!done) throw new Error(`Variant ${line.variantId} of an order is missing`);
    }
  }
}

import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { type CartLine, CartsRepository } from '../infrastructure/carts.repository.js';

/**
 * The cart, as checkout sees it (exported). Building blocks that run in the caller's transaction,
 * so the order module never queries `carts` itself (module rule 2). No rules here: what may be
 * ordered is the order module's decision.
 */
@Injectable()
export class CheckoutCartService {
  constructor(private readonly carts: CartsRepository) {}

  /**
   * Locks the cart row until the transaction ends (the same lock as every cart change). A second
   * "Pay" for this cart waits here; when it goes on, the first one has committed and deleted the
   * cart. False if there is no such cart in this store.
   */
  lock(tx: TenantTx, storeId: string, cartId: string): Promise<boolean> {
    return this.carts.lock(tx, storeId, cartId);
  }

  lines(tx: TenantTx, storeId: string, cartId: string): Promise<CartLine[]> {
    return this.carts.lines(tx, storeId, cartId);
  }

  /** It has been bought: the next "add to cart" starts a new cart. */
  delete(tx: TenantTx, storeId: string, cartId: string): Promise<void> {
    return this.carts.delete(tx, storeId, cartId);
  }
}

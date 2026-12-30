import { Injectable } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

export interface CartLine {
  variantId: string;
  quantity: number;
}

/**
 * Queries `carts` and `cart_items` (module rule 2). `tx` must be in the store (TenantDb.run); the
 * queries also filter by store (two layers).
 */
@Injectable()
export class CartsRepository {
  async create(tx: TenantTx, storeId: string): Promise<string> {
    const { id } = await tx.cart.create({ data: { storeId }, select: { id: true } });
    return id;
  }

  async exists(tx: TenantTx, storeId: string, cartId: string): Promise<boolean> {
    return (await tx.cart.count({ where: { id: cartId, storeId } })) > 0;
  }

  /**
   * "I am changing this cart": marks it as used now (for the cleanup job later) and locks its row
   * until the transaction ends, so two changes to one cart run one after the other and each one's
   * checks see the other's result. False if there is no such cart in this store.
   */
  async lock(tx: TenantTx, storeId: string, cartId: string): Promise<boolean> {
    const { count } = await tx.cart.updateMany({
      where: { id: cartId, storeId },
      data: { updatedAt: new Date() },
    });
    return count === 1;
  }

  async lines(tx: TenantTx, storeId: string, cartId: string): Promise<CartLine[]> {
    return tx.cartItem.findMany({
      where: { storeId, cartId },
      select: { variantId: true, quantity: true },
    });
  }

  /** The number of lines changed: 0 when this variant is not in the cart. */
  async setQuantity(
    tx: TenantTx,
    line: CartLine & { storeId: string; cartId: string },
  ): Promise<number> {
    const { storeId, cartId, variantId, quantity } = line;
    return (
      await tx.cartItem.updateMany({ where: { storeId, cartId, variantId }, data: { quantity } })
    ).count;
  }

  /** The whole cart; its lines go with it (CASCADE). */
  async delete(tx: TenantTx, storeId: string, cartId: string): Promise<void> {
    await tx.cart.deleteMany({ where: { id: cartId, storeId } });
  }

  /** The number of lines removed: 0 when this variant is not in the cart. */
  async remove(
    tx: TenantTx,
    line: { storeId: string; cartId: string; variantId: string },
  ): Promise<number> {
    return (await tx.cartItem.deleteMany({ where: line })).count;
  }

  /**
   * Adds `quantity` in one statement: a new line, or `quantity + n` if the variant is already in
   * the cart (the primary key is (cart_id, variant_id)). Written as SQL so it is visible that it
   * is one statement: no "read, add in JavaScript, write" for two clicks to overwrite.
   */
  async add(tx: TenantTx, line: CartLine & { storeId: string; cartId: string }): Promise<void> {
    await tx.$executeRaw`
      INSERT INTO cart_items (cart_id, variant_id, store_id, quantity)
      VALUES (${line.cartId}::uuid, ${line.variantId}::uuid, ${line.storeId}::uuid, ${line.quantity})
      ON CONFLICT (cart_id, variant_id)
      DO UPDATE SET quantity = cart_items.quantity + EXCLUDED.quantity`;
  }
}

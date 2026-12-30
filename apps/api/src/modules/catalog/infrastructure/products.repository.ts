import { Injectable } from '@nestjs/common';
import type { ProductStatus } from '../../../generated/prisma/enums.js';
import { foreignKeyViolation, uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

export interface VariantRecord {
  id: string;
  title: string;
  sku: string;
  priceCents: number;
  stockQuantity: number;
}

export interface ProductRecord {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  status: ProductStatus;
  version: number;
  variants: VariantRecord[];
  createdAt: Date;
  updatedAt: Date;
}

export interface ProductSummary extends Omit<ProductRecord, 'variants'> {
  variantCount: number;
  minPriceCents: number;
  maxPriceCents: number;
  totalStock: number;
}

export interface NewProduct {
  storeId: string;
  title: string;
  slug: string;
  description: string | null;
  status: ProductStatus;
  variants: Omit<VariantRecord, 'id'>[];
}

const PRODUCT_FIELDS = {
  id: true,
  title: true,
  slug: true,
  description: true,
  status: true,
  version: true,
  createdAt: true,
  updatedAt: true,
} as const;

const VARIANT_FIELDS = {
  id: true,
  title: true,
  sku: true,
  priceCents: true,
  stockQuantity: true,
} as const;

/** A variant, always found through its store and its product. */
export interface VariantKey {
  storeId: string;
  productId: string;
  id: string;
}

/** Which unique rule a write broke, so the caller can name the field. */
export type Taken = 'slug' | 'sku';

/**
 * Queries `products` and `product_variants` (module rule 2). `tx` must be in the store
 * (TenantDb.run); the queries also filter by store (two layers, as since 9.2).
 */
@Injectable()
export class ProductsRepository {
  /** The product and its variants, in one transaction; or which unique rule it broke. */
  async insert(tx: TenantTx, product: NewProduct): Promise<{ id: string } | { taken: Taken }> {
    try {
      const { id } = await tx.product.create({
        data: {
          storeId: product.storeId,
          title: product.title,
          slug: product.slug,
          description: product.description,
          status: product.status,
        },
        select: { id: true },
      });
      await tx.productVariant.createMany({
        data: product.variants.map((v) => ({ ...v, storeId: product.storeId, productId: id })),
      });
      return { id };
    } catch (error) {
      // The unique indexes are the real guards: a check before the insert can be overtaken.
      const index = uniqueViolation(error);
      if (index === 'products_store_id_slug_key') return { taken: 'slug' };
      if (index === 'product_variants_store_id_sku_key') return { taken: 'sku' };
      throw error;
    }
  }

  /**
   * Optimistic locking (R8): moves the version on, and applies `changes`, **only if** the product
   * is still at `version`. 0 rows means someone saved first (or the product does not exist).
   * The UPDATE also locks the product row until the transaction ends: two changes to one product
   * run one after the other, so the second one finds the version already moved on.
   */
  async updateIfVersion(
    tx: TenantTx,
    storeId: string,
    id: string,
    version: number,
    changes: Partial<Pick<ProductRecord, 'title' | 'slug' | 'description' | 'status'>> = {},
  ): Promise<number | { taken: Taken }> {
    try {
      const { count } = await tx.product.updateMany({
        where: { id, storeId, version },
        data: { ...changes, version: { increment: 1 }, updatedAt: new Date() },
      });
      return count;
    } catch (error) {
      if (uniqueViolation(error) === 'products_store_id_slug_key') return { taken: 'slug' };
      throw error;
    }
  }

  async exists(tx: TenantTx, storeId: string, id: string): Promise<boolean> {
    return (await tx.product.count({ where: { id, storeId } })) > 0;
  }

  async variantCount(tx: TenantTx, storeId: string, productId: string): Promise<number> {
    return tx.productVariant.count({ where: { storeId, productId } });
  }

  /** False when the SKU is already used in this store. */
  async insertVariant(
    tx: TenantTx,
    variant: Omit<VariantRecord, 'id'> & { storeId: string; productId: string },
  ): Promise<boolean> {
    return whenSkuFree(async () => {
      await tx.productVariant.create({ data: variant, select: { id: true } });
    });
  }

  /** The number of variants changed (0: not a variant of this product), or false: SKU taken. */
  async updateVariant(
    tx: TenantTx,
    where: VariantKey,
    changes: Partial<Pick<VariantRecord, 'title' | 'sku' | 'priceCents'>>,
  ): Promise<number | false> {
    let count = 0;
    const free = await whenSkuFree(async () => {
      ({ count } = await tx.productVariant.updateMany({
        where,
        data: { ...changes, updatedAt: new Date() },
      }));
    });
    return free ? count : false;
  }

  /**
   * The number of variants deleted (0: not a variant of this product), or 'ordered': an order
   * points to it, and the database keeps it (order_items → variant is ON DELETE RESTRICT).
   */
  async deleteVariant(tx: TenantTx, where: VariantKey): Promise<number | 'ordered'> {
    return whenNotOrdered(async () => (await tx.productVariant.deleteMany({ where })).count);
  }

  /**
   * Deletes the product **only if** it is still at `version` (as updateIfVersion). Its variants
   * go with it (CASCADE), and with them any cart lines; 'ordered' if one of them was ordered.
   */
  async deleteIfVersion(
    tx: TenantTx,
    storeId: string,
    id: string,
    version: number,
  ): Promise<number | 'ordered'> {
    return whenNotOrdered(
      async () => (await tx.product.deleteMany({ where: { id, storeId, version } })).count,
    );
  }

  /**
   * R7: `stock = stock + change` in **one** UPDATE, and only if the result stays within 0..max
   * (`stock >= -change` is `stock + change >= 0`). The database does the sum while it holds the
   * row, so two adjustments at once both count. The new stock, or null if nothing was changed.
   */
  async adjustStock(
    tx: TenantTx,
    where: VariantKey,
    change: number,
    max: number,
  ): Promise<number | null> {
    const { count } = await tx.productVariant.updateMany({
      where: { ...where, stockQuantity: { gte: -change, lte: max - change } },
      data: { stockQuantity: { increment: change }, updatedAt: new Date() },
    });
    // Read under the row lock the UPDATE took: no one else can change it before we commit.
    return count === 0 ? null : this.stockOf(tx, where);
  }

  /**
   * Checkout takes stock: "only if there is enough, and the product is still active", checked by
   * the database as it writes the row. False if it was not taken. The UPDATE locks the variant row
   * until commit, so a second checkout of the same variant waits here, then sees what is left.
   */
  async takeStock(
    tx: TenantTx,
    where: { storeId: string; id: string },
    quantity: number,
  ): Promise<boolean> {
    const changed = await tx.$executeRaw`
      UPDATE product_variants v
      SET stock_quantity = v.stock_quantity - ${quantity}, updated_at = now()
      FROM products p
      WHERE v.id = ${where.id}::uuid AND v.store_id = ${where.storeId}::uuid
        AND p.id = v.product_id AND p.store_id = v.store_id AND p.status = 'active'
        AND v.stock_quantity >= ${quantity}`;
    return changed === 1;
  }

  /**
   * Adds stock back (a cancelled order, Step 12), whatever the product's status, and with no
   * upper cap: the units were on the shelf before the sale. False if no such variant.
   */
  async putBackStock(
    tx: TenantTx,
    where: { storeId: string; id: string },
    quantity: number,
  ): Promise<boolean> {
    const changed = await tx.$executeRaw`
      UPDATE product_variants
      SET stock_quantity = stock_quantity + ${quantity}, updated_at = now()
      WHERE id = ${where.id}::uuid AND store_id = ${where.storeId}::uuid`;
    return changed === 1;
  }

  async stockOf(tx: TenantTx, where: VariantKey): Promise<number | null> {
    const row = await tx.productVariant.findFirst({ where, select: { stockQuantity: true } });
    return row?.stockQuantity ?? null;
  }

  async slugExists(tx: TenantTx, storeId: string, slug: string): Promise<boolean> {
    return (await tx.product.count({ where: { storeId, slug } })) > 0;
  }

  /** Which of these SKUs the store already uses. */
  async existingSkus(tx: TenantTx, storeId: string, skus: string[]): Promise<Set<string>> {
    const rows = await tx.productVariant.findMany({
      where: { storeId, sku: { in: skus } },
      select: { sku: true },
    });
    return new Set(rows.map((r) => r.sku));
  }

  /** Variants with their product's title, URL name and status, for a cart. Unknown ids are left out. */
  async variantsWithProduct(tx: TenantTx, storeId: string, ids: string[]) {
    if (ids.length === 0) return [];
    return tx.productVariant.findMany({
      where: { storeId, id: { in: ids } },
      select: {
        ...VARIANT_FIELDS,
        product: { select: { title: true, slug: true, status: true } },
      },
    });
  }

  /** An active product by its URL name: what a shopper may open. Drafts and archived ones: null. */
  async findActiveBySlug(
    tx: TenantTx,
    storeId: string,
    slug: string,
  ): Promise<ProductRecord | null> {
    return tx.product.findFirst({
      where: { storeId, slug, status: 'active' },
      select: { ...PRODUCT_FIELDS, variants: { select: VARIANT_FIELDS, orderBy: { id: 'asc' } } },
    });
  }

  async findById(tx: TenantTx, storeId: string, id: string): Promise<ProductRecord | null> {
    return tx.product.findFirst({
      where: { id, storeId },
      select: { ...PRODUCT_FIELDS, variants: { select: VARIANT_FIELDS, orderBy: { id: 'asc' } } },
    });
  }

  /**
   * One page, newest first. Ids are UUIDv7, which start with the time they were made, so
   * "newest first" is "highest id first", and the cursor is simply "ids below the last one".
   * The index (store_id, id) serves this directly, however many products a store has.
   */
  async listPage(
    tx: TenantTx,
    storeId: string,
    page: { after?: string; status?: ProductStatus; take: number },
  ): Promise<ProductSummary[]> {
    const products = await tx.product.findMany({
      where: {
        storeId,
        ...(page.status && { status: page.status }),
        ...(page.after && { id: { lt: page.after } }),
      },
      orderBy: { id: 'desc' },
      take: page.take,
      select: PRODUCT_FIELDS,
    });
    if (products.length === 0) return [];

    // One grouped query for the whole page, not one query per product.
    const stats = await tx.productVariant.groupBy({
      by: ['productId'],
      where: { storeId, productId: { in: products.map((p) => p.id) } },
      _count: { _all: true },
      _min: { priceCents: true },
      _max: { priceCents: true },
      _sum: { stockQuantity: true },
    });
    const byProduct = new Map(stats.map((s) => [s.productId, s]));
    return products.map((p) => {
      const s = byProduct.get(p.id);
      return {
        ...p,
        variantCount: s?._count._all ?? 0,
        minPriceCents: s?._min.priceCents ?? 0,
        maxPriceCents: s?._max.priceCents ?? 0,
        totalStock: s?._sum.stockQuantity ?? 0,
      };
    });
  }
}

/** Runs the write; false if it broke "one SKU per store" (the unique index decides). */
async function whenSkuFree(write: () => Promise<void>): Promise<boolean> {
  try {
    await write();
    return true;
  } catch (error) {
    if (uniqueViolation(error) === 'product_variants_store_id_sku_key') return false;
    throw error;
  }
}

/** Runs the delete; 'ordered' if an order still points to a variant it would delete. */
async function whenNotOrdered(remove: () => Promise<number>): Promise<number | 'ordered'> {
  try {
    return await remove();
  } catch (error) {
    if (foreignKeyViolation(error)) return 'ordered';
    throw error;
  }
}

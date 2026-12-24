import { Injectable } from '@nestjs/common';
import type { ProductStatus } from '../../../generated/prisma/enums.js';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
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

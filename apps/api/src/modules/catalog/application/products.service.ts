import { HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { type FieldError, FieldErrorsException } from '../../../common/field-errors.exception.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import type { CreateProductInput } from '../api/product.schemas.js';
import { slugFromTitle } from '../domain/slug.js';
import {
  type ProductRecord,
  type ProductSummary,
  ProductsRepository,
} from '../infrastructure/products.repository.js';
import type { ProductStatus } from '../../../generated/prisma/enums.js';

export const PRODUCT_PAGE_SIZE = 50;

export interface ProductPage {
  products: ProductSummary[];
  /** Pass as `?after=` for the next page; `null` on the last page. */
  nextCursor: string | null;
}

const SLUG_TAKEN: FieldError = {
  in: 'body',
  field: 'slug',
  message: 'Another product in this store already uses this URL name.',
};

/**
 * The merchant's products (R5, R6). The store guard has checked the permission and set the store;
 * every recipe runs in one transaction in that store.
 */
@Injectable()
export class ProductsService {
  constructor(
    private readonly tenantDb: TenantDb,
    private readonly context: StoreContext,
    private readonly products: ProductsRepository,
  ) {}

  /** A product and its variants, together or not at all: a product never exists without one. */
  async create(input: CreateProductInput): Promise<ProductRecord> {
    const storeId = this.context.requireStoreId();
    const slug = input.slug ?? slugFromTitle(input.title);
    if (!slug) {
      throw new FieldErrorsException(HttpStatus.BAD_REQUEST, 'The request is not valid.', [
        {
          in: 'body',
          field: 'slug',
          message: 'Choose a URL name: none could be made from the title.',
        },
      ]);
    }

    return this.tenantDb.run(async (tx) => {
      // Friendly first: name every taken value at once, so the form can mark each field.
      await this.rejectTaken(
        tx,
        storeId,
        slug,
        input.variants.map((v) => v.sku),
      );

      const result = await this.products.insert(tx, {
        storeId,
        title: input.title,
        slug,
        description: input.description,
        status: input.status,
        variants: input.variants,
      });
      // Taken in the meantime (two creates at once): the unique index decided.
      if ('taken' in result) {
        throw conflict([result.taken === 'slug' ? SLUG_TAKEN : skuTaken('variants')]);
      }
      return this.mustFind(tx, storeId, result.id);
    });
  }

  async list(query: { after?: string; status?: ProductStatus }): Promise<ProductPage> {
    const storeId = this.context.requireStoreId();
    return this.tenantDb.run(async (tx) => {
      // One extra row tells us whether another page exists, without counting everything.
      const rows = await this.products.listPage(tx, storeId, {
        ...query,
        take: PRODUCT_PAGE_SIZE + 1,
      });
      const products = rows.slice(0, PRODUCT_PAGE_SIZE);
      const hasMore = rows.length > PRODUCT_PAGE_SIZE;
      return { products, nextCursor: hasMore ? (products.at(-1)?.id ?? null) : null };
    });
  }

  get(productId: string): Promise<ProductRecord> {
    const storeId = this.context.requireStoreId();
    return this.tenantDb.run((tx) => this.mustFind(tx, storeId, productId));
  }

  private async rejectTaken(tx: TenantTx, storeId: string, slug: string, skus: string[]) {
    const errors: FieldError[] = [];
    if (await this.products.slugExists(tx, storeId, slug)) errors.push(SLUG_TAKEN);
    const taken = await this.products.existingSkus(tx, storeId, skus);
    skus.forEach((sku, index) => {
      if (taken.has(sku)) errors.push(skuTaken(`variants.${index}.sku`));
    });
    if (errors.length > 0) throw conflict(errors);
  }

  private async mustFind(tx: TenantTx, storeId: string, id: string): Promise<ProductRecord> {
    const product = await this.products.findById(tx, storeId, id);
    if (!product) throw new NotFoundException('Product not found.');
    return product;
  }
}

function skuTaken(field: string): FieldError {
  return { in: 'body', field, message: 'Another variant in this store already uses this SKU.' };
}

function conflict(errors: FieldError[]): FieldErrorsException {
  return new FieldErrorsException(HttpStatus.CONFLICT, 'Already in use.', errors);
}

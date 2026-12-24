import { ConflictException, HttpStatus, Injectable, NotFoundException } from '@nestjs/common';
import { type FieldError, FieldErrorsException } from '../../../common/field-errors.exception.js';
import { StoreContext } from '../../../platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../../../platform/database/tenant-db.js';
import {
  type AddVariantInput,
  type CreateProductInput,
  MAX_VARIANTS,
  type UpdateProductInput,
  type UpdateVariantInput,
} from '../api/product.schemas.js';
import { slugFromTitle } from '../domain/slug.js';
import {
  type ProductRecord,
  type ProductSummary,
  ProductsRepository,
} from '../infrastructure/products.repository.js';
import type { ProductStatus } from '../../../generated/prisma/enums.js';

export const PRODUCT_PAGE_SIZE = 50;

/** The version the person loaded, and where they sent it (for the field error). */
interface VersionSource {
  version: number;
  in: 'body' | 'query';
}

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

  /** Title, URL name, description or status (R5), from the version the person loaded (R8). */
  update(productId: string, input: UpdateProductInput): Promise<ProductRecord> {
    const { version, ...changes } = input;
    return this.change(productId, async (tx) => {
      await this.claim(tx, productId, { version, in: 'body' }, changes);
    });
  }

  async addVariant(productId: string, input: AddVariantInput): Promise<ProductRecord> {
    const { version, ...variant } = input;
    return this.change(productId, async (tx, storeId) => {
      await this.claim(tx, productId, { version, in: 'body' });
      // Counted after the claim: the product row is locked, so no one else adds one meanwhile.
      if ((await this.products.variantCount(tx, storeId, productId)) >= MAX_VARIANTS) {
        throw new ConflictException(`A product can have at most ${MAX_VARIANTS} variants.`);
      }
      const saved = await this.products.insertVariant(tx, { ...variant, storeId, productId });
      if (!saved) throw conflict([skuTaken('sku')]);
    });
  }

  updateVariant(
    productId: string,
    variantId: string,
    input: UpdateVariantInput,
  ): Promise<ProductRecord> {
    const { version, ...changes } = input;
    return this.change(productId, async (tx, storeId) => {
      await this.claim(tx, productId, { version, in: 'body' });
      const result = await this.products.updateVariant(
        tx,
        { storeId, productId, id: variantId },
        changes,
      );
      if (result === false) throw conflict([skuTaken('sku')]);
      if (result === 0) throw new NotFoundException('Variant not found.');
    });
  }

  /**
   * R6: the last variant cannot go. Deleted first, then "is one left?" is checked: if not, the
   * error rolls the delete back. The claim locked the product, so two people deleting the last
   * two variants at once cannot both win: the second one's version is already stale.
   */
  deleteVariant(productId: string, variantId: string, version: number): Promise<ProductRecord> {
    return this.change(productId, async (tx, storeId) => {
      await this.claim(tx, productId, { version, in: 'query' });
      const deleted = await this.products.deleteVariant(tx, { storeId, productId, id: variantId });
      if (deleted === 'ordered') throw ordered('This variant');
      if (deleted === 0) throw new NotFoundException('Variant not found.');
      if ((await this.products.variantCount(tx, storeId, productId)) === 0) {
        throw new ConflictException('A product needs at least one variant.');
      }
    });
  }

  /**
   * The product and its variants, from the version the person loaded. Once it has been ordered
   * it stays (past orders point to it): the merchant archives it instead.
   */
  async delete(productId: string, version: number): Promise<void> {
    const storeId = this.context.requireStoreId();
    await this.tenantDb.run(async (tx) => {
      const deleted = await this.products.deleteIfVersion(tx, storeId, productId, version);
      if (deleted === 'ordered') throw ordered('This product');
      if (deleted === 0) await this.refuseStale(tx, productId, { version, in: 'query' });
    });
  }

  /** One change to a product: its steps, in one transaction, then the product as it is now. */
  private change(
    productId: string,
    steps: (tx: TenantTx, storeId: string) => Promise<void>,
  ): Promise<ProductRecord> {
    const storeId = this.context.requireStoreId();
    return this.tenantDb.run(async (tx) => {
      await steps(tx, storeId);
      return this.mustFind(tx, storeId, productId);
    });
  }

  /**
   * "I am changing the product I loaded at this version": moves the version on, or answers
   * 404 (no such product here) or 409 (someone saved first, with the version it is at now).
   */
  private async claim(
    tx: TenantTx,
    productId: string,
    loaded: VersionSource,
    changes: Omit<UpdateProductInput, 'version'> = {},
  ): Promise<void> {
    const storeId = this.context.requireStoreId();
    const result = await this.products.updateIfVersion(
      tx,
      storeId,
      productId,
      loaded.version,
      changes,
    );
    if (typeof result === 'object') throw conflict([SLUG_TAKEN]);
    if (result === 0) await this.refuseStale(tx, productId, loaded);
  }

  /** Nothing matched "this product at this version": 404 if there is no such product, else 409. */
  private async refuseStale(
    tx: TenantTx,
    productId: string,
    loaded: VersionSource,
  ): Promise<never> {
    const storeId = this.context.requireStoreId();
    const current = await this.products.findById(tx, storeId, productId);
    if (!current) throw new NotFoundException('Product not found.');
    throw new FieldErrorsException(
      HttpStatus.CONFLICT,
      'This product was changed by someone else. Reload it to see the changes.',
      [
        {
          in: loaded.in,
          field: 'version',
          message: `The product is now at version ${current.version}.`,
        },
      ],
    );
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

function ordered(what: string): ConflictException {
  return new ConflictException(`${what} has orders. Archive the product instead.`);
}

import { Controller, Get, Param, Query } from '@nestjs/common';
import { Public } from '../../../common/public.decorator.js';
import { storefrontSlugSchema } from '../../stores/api/storefront.schemas.js';
import { StorefrontProductsService } from '../application/storefront-products.service.js';
import type { ProductRecord, ProductSummary } from '../infrastructure/products.repository.js';
import { storefrontListQuerySchema, storefrontProductSlugSchema } from './storefront.schemas.js';

/**
 * The shopper's view of a store's products. Public: no sign-in. Never sends a SKU or a stock
 * number (answer 1 of the Step 11 plan: competitors cannot read a store's stock).
 */
@Controller('storefront/:storeSlug/products')
export class StorefrontProductsController {
  constructor(private readonly products: StorefrontProductsService) {}

  @Get()
  @Public()
  async list(
    @Param('storeSlug', { schema: storefrontSlugSchema }) storeSlug: string,
    @Query({ schema: storefrontListQuerySchema }) query: { after?: string },
  ) {
    const page = await this.products.list(storeSlug, query.after);
    return { products: page.products.map(toCard), nextCursor: page.nextCursor };
  }

  @Get(':productSlug')
  @Public()
  async get(
    @Param('storeSlug', { schema: storefrontSlugSchema }) storeSlug: string,
    @Param('productSlug', { schema: storefrontProductSlugSchema }) productSlug: string,
  ) {
    return toPage(await this.products.get(storeSlug, productSlug));
  }
}

/** A product card in the grid: "from $12.99", or "Sold out". */
function toCard(p: ProductSummary) {
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    minPriceCents: p.minPriceCents,
    maxPriceCents: p.maxPriceCents,
    available: p.totalStock > 0,
  };
}

function toPage(p: ProductRecord) {
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    description: p.description,
    variants: p.variants.map((v) => ({
      id: v.id,
      title: v.title,
      priceCents: v.priceCents,
      available: v.stockQuantity > 0,
    })),
  };
}

import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import { RequirePermission } from '../../access/api/store-access.decorators.js';
import { ProductsService } from '../application/products.service.js';
import type { ProductRecord, ProductSummary } from '../infrastructure/products.repository.js';
import {
  type CreateProductInput,
  createProductSchema,
  type ListProductsQuery,
  listProductsQuerySchema,
  productIdSchema,
} from './product.schemas.js';

/** The merchant dashboard's products. The store guard checks :storeId and the permission. */
@Controller('stores/:storeId/products')
export class ProductsController {
  constructor(private readonly products: ProductsService) {}

  @Get()
  @RequirePermission('products:read')
  async list(@Query({ schema: listProductsQuerySchema }) query: ListProductsQuery) {
    const page = await this.products.list(query);
    return { products: page.products.map(toSummaryView), nextCursor: page.nextCursor };
  }

  @Get(':productId')
  @RequirePermission('products:read')
  async get(@Param('productId', { schema: productIdSchema }) productId: string) {
    return toView(await this.products.get(productId));
  }

  @Post()
  @RequirePermission('products:write')
  async create(@Body({ schema: createProductSchema }) body: CreateProductInput) {
    return toView(await this.products.create(body));
  }
}

/** Fields picked one by one, so a column added later is never sent by accident. */
function toView(p: ProductRecord) {
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    description: p.description,
    status: p.status,
    version: p.version,
    variants: p.variants.map((v) => ({
      id: v.id,
      title: v.title,
      sku: v.sku,
      priceCents: v.priceCents,
      stockQuantity: v.stockQuantity,
    })),
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

function toSummaryView(p: ProductSummary) {
  return {
    id: p.id,
    title: p.title,
    slug: p.slug,
    status: p.status,
    version: p.version,
    variantCount: p.variantCount,
    minPriceCents: p.minPriceCents,
    maxPriceCents: p.maxPriceCents,
    totalStock: p.totalStock,
    createdAt: p.createdAt.toISOString(),
    updatedAt: p.updatedAt.toISOString(),
  };
}

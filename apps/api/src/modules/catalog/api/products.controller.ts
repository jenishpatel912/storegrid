import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import { RequirePermission } from '../../access/api/store-access.decorators.js';
import { ProductsService } from '../application/products.service.js';
import { StockService } from '../application/stock.service.js';
import type { ProductRecord, ProductSummary } from '../infrastructure/products.repository.js';
import {
  type AddVariantInput,
  addVariantSchema,
  type CreateProductInput,
  createProductSchema,
  type ListProductsQuery,
  listProductsQuerySchema,
  productIdSchema,
  type StockAdjustmentInput,
  stockAdjustmentSchema,
  type UpdateProductInput,
  updateProductSchema,
  type UpdateVariantInput,
  updateVariantSchema,
  variantIdSchema,
  type VersionQuery,
  versionQuerySchema,
} from './product.schemas.js';

/** The merchant dashboard's products. The store guard checks :storeId and the permission. */
@Controller('stores/:storeId/products')
export class ProductsController {
  constructor(
    private readonly products: ProductsService,
    private readonly stock: StockService,
  ) {}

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

  // Every change below answers with the whole product, so the page gets the new version.

  @Patch(':productId')
  @RequirePermission('products:write')
  async update(
    @Param('productId', { schema: productIdSchema }) productId: string,
    @Body({ schema: updateProductSchema }) body: UpdateProductInput,
  ) {
    return toView(await this.products.update(productId, body));
  }

  @Post(':productId/variants')
  @RequirePermission('products:write')
  async addVariant(
    @Param('productId', { schema: productIdSchema }) productId: string,
    @Body({ schema: addVariantSchema }) body: AddVariantInput,
  ) {
    return toView(await this.products.addVariant(productId, body));
  }

  @Patch(':productId/variants/:variantId')
  @RequirePermission('products:write')
  async updateVariant(
    @Param('productId', { schema: productIdSchema }) productId: string,
    @Param('variantId', { schema: variantIdSchema }) variantId: string,
    @Body({ schema: updateVariantSchema }) body: UpdateVariantInput,
  ) {
    return toView(await this.products.updateVariant(productId, variantId, body));
  }

  /** 200 with the product, not 204: the page needs the product's new version. */
  @Delete(':productId/variants/:variantId')
  @RequirePermission('products:write')
  async deleteVariant(
    @Param('productId', { schema: productIdSchema }) productId: string,
    @Param('variantId', { schema: variantIdSchema }) variantId: string,
    @Query({ schema: versionQuerySchema }) query: VersionQuery,
  ) {
    return toView(await this.products.deleteVariant(productId, variantId, query.version));
  }

  /** 204: the product is gone, there is nothing to send back. */
  @Delete(':productId')
  @HttpCode(HttpStatus.NO_CONTENT)
  @RequirePermission('products:write')
  async delete(
    @Param('productId', { schema: productIdSchema }) productId: string,
    @Query({ schema: versionQuerySchema }) query: VersionQuery,
  ): Promise<void> {
    await this.products.delete(productId, query.version);
  }

  /** 200, not 201: nothing new is stored, the stock number changes. Not tied to the version. */
  @Post(':productId/variants/:variantId/stock-adjustments')
  @HttpCode(HttpStatus.OK)
  @RequirePermission('products:write')
  adjustStock(
    @Param('productId', { schema: productIdSchema }) productId: string,
    @Param('variantId', { schema: variantIdSchema }) variantId: string,
    @Body({ schema: stockAdjustmentSchema }) body: StockAdjustmentInput,
  ) {
    return this.stock.adjust(productId, variantId, body.change);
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

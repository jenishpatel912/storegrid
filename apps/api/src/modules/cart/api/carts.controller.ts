import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post } from '@nestjs/common';
import { Public } from '../../../common/public.decorator.js';
import { storefrontSlugSchema } from '../../stores/api/storefront.schemas.js';
import { CartsService } from '../application/carts.service.js';
import { type AddToCartInput, addToCartSchema, cartIdSchema } from './cart.schemas.js';

/**
 * The shopper's cart. Public: no sign-in. The website keeps the cart id (a cookie) and sends it
 * in the path; the id is the shopper's key to the cart.
 */
@Controller('storefront/:storeSlug/carts')
export class CartsController {
  constructor(private readonly carts: CartsService) {}

  /** 201: a new cart, with its first item. */
  @Post()
  @Public()
  create(
    @Param('storeSlug', { schema: storefrontSlugSchema }) storeSlug: string,
    @Body({ schema: addToCartSchema }) body: AddToCartInput,
  ) {
    return this.carts.create(storeSlug, body);
  }

  @Get(':cartId')
  @Public()
  get(
    @Param('storeSlug', { schema: storefrontSlugSchema }) storeSlug: string,
    @Param('cartId', { schema: cartIdSchema }) cartId: string,
  ) {
    return this.carts.get(storeSlug, cartId);
  }

  /** 200, not 201: the answer is the cart, which already existed. */
  @Post(':cartId/items')
  @HttpCode(HttpStatus.OK)
  @Public()
  add(
    @Param('storeSlug', { schema: storefrontSlugSchema }) storeSlug: string,
    @Param('cartId', { schema: cartIdSchema }) cartId: string,
    @Body({ schema: addToCartSchema }) body: AddToCartInput,
  ) {
    return this.carts.add(storeSlug, cartId, body);
  }
}

import { Controller, Get, Param } from '@nestjs/common';
import { Public } from '../../../common/public.decorator.js';
import { StoresService } from '../application/stores.service.js';
import { storefrontSlugSchema } from './storefront.schemas.js';

/** What a shopper's page needs to know about the store: its name for the header, its currency. */
@Controller('storefront/:storeSlug')
export class StorefrontStoreController {
  constructor(private readonly stores: StoresService) {}

  @Get()
  @Public()
  async get(@Param('storeSlug', { schema: storefrontSlugSchema }) storeSlug: string) {
    const store = await this.stores.findBySlug(storeSlug);
    return { name: store.name, slug: store.slug, currency: store.currency };
  }
}

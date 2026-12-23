import { Body, Controller, Get, Patch } from '@nestjs/common';
import { StoreContext } from '../../../platform/database/store-context.js';
import { RequireMembership, RequirePermission } from '../../access/api/store-access.decorators.js';
import type { StoreRecord } from '../infrastructure/stores.repository.js';
import { StoresService } from '../application/stores.service.js';
import { type RenameStoreInput, renameStoreSchema } from './store.schemas.js';

/**
 * The merchant dashboard's view of one store. The store guard checks :storeId and puts it in the
 * request context; handlers read it from there, never from the URL, so the store used is always
 * the store that was checked.
 */
@Controller('stores/:storeId')
export class StoresController {
  constructor(
    private readonly stores: StoresService,
    private readonly context: StoreContext,
  ) {}

  @Get()
  @RequireMembership()
  async get() {
    return toResponse(await this.stores.get(this.context.requireStoreId()));
  }

  @Patch()
  @RequirePermission('store:settings')
  async rename(@Body({ schema: renameStoreSchema }) body: RenameStoreInput) {
    return toResponse(await this.stores.rename(this.context.requireStoreId(), body.name));
  }
}

function toResponse(store: StoreRecord) {
  return { id: store.id, slug: store.slug, name: store.name, currency: store.currency };
}

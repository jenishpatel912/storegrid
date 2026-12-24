import { Controller, Get, Param, Query } from '@nestjs/common';
import { RequirePlatformPermission } from '../../access/api/platform-access.decorators.js';
import { AdminStoresService } from '../application/admin-stores.service.js';
import {
  type AdminStoresQuery,
  adminStoresQuerySchema,
  storeIdSchema,
} from './admin-stores.schemas.js';

/**
 * StoreGrid staff (platform members), not merchants. A store's Owner gets 403 here; a Super Admin
 * gets 403 on a store's own routes (/stores/...) unless they are also a member of that store.
 */
@Controller('admin/stores')
export class AdminStoresController {
  constructor(private readonly stores: AdminStoresService) {}

  @Get()
  @RequirePlatformPermission('stores:read')
  async list(@Query({ schema: adminStoresQuerySchema }) query: AdminStoresQuery) {
    const page = await this.stores.list(query.after);
    return {
      stores: page.stores.map((s) => ({ ...s, createdAt: s.createdAt.toISOString() })),
      nextCursor: page.nextCursor,
    };
  }

  @Get(':storeId')
  @RequirePlatformPermission('stores:read')
  async get(@Param('storeId', { schema: storeIdSchema }) storeId: string) {
    return this.stores.get(storeId);
  }
}

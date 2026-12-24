import { Injectable } from '@nestjs/common';
import { StoreAccessService } from '../../access/application/store-access.service.js';
import type { StorePermission } from '../../access/domain/permissions.js';
import { StoresService } from '../../stores/application/stores.service.js';

export interface MyStore {
  id: string;
  slug: string;
  name: string;
  role: { name: string; permissions: StorePermission[] };
}

/**
 * "Which stores am I in, and what may I do there?" (R4). Two modules each answer their half:
 * access knows memberships and roles, stores knows names. Neither reads the other's tables.
 */
@Injectable()
export class MyStoresService {
  constructor(
    private readonly access: StoreAccessService,
    private readonly stores: StoresService,
  ) {}

  async list(): Promise<MyStore[]> {
    const memberships = await this.access.myMemberships();
    const found = await this.stores.findMany(memberships.map((m) => m.storeId));
    const stores = new Map(found.map((store) => [store.id, store]));
    return memberships.flatMap((m) => {
      const store = stores.get(m.storeId);
      // Cannot be missing (a foreign key links them); skipped rather than answered half-empty.
      if (!store) return [];
      return [
        {
          id: store.id,
          slug: store.slug,
          name: store.name,
          role: { name: m.roleName, permissions: m.permissions },
        },
      ];
    });
  }
}

import { Injectable, NotFoundException } from '@nestjs/common';
import type { TenantTx } from '../../../platform/database/tenant-db.js';
import { isReservedSlug } from '../domain/store-slug.js';
import { type StoreRecord, StoresRepository } from '../infrastructure/stores.repository.js';

export type SlugAvailability = 'available' | 'taken' | 'reserved';

/**
 * Stores as other modules see them. Every method takes the caller's transaction, so a store can be
 * created in the same transaction as its owner and roles (sign-up).
 */
@Injectable()
export class StoresService {
  constructor(private readonly stores: StoresRepository) {}

  /** The store, for a caller already checked against it (a store guard ran). */
  async get(storeId: string): Promise<StoreRecord> {
    const store = await this.stores.findById(storeId);
    if (!store) throw new NotFoundException('Store not found.');
    return store;
  }

  /**
   * The store a storefront address names (`/storefront/acme/...`). Public: anyone may ask, and
   * a store's name, URL name and currency are shown to every shopper anyway.
   */
  async findBySlug(slug: string): Promise<StoreRecord> {
    const store = await this.stores.findBySlug(slug);
    if (!store) throw new NotFoundException('Store not found.');
    return store;
  }

  /** Several stores by id, in no particular order; ids that do not exist are left out. */
  async findMany(storeIds: string[]): Promise<StoreRecord[]> {
    if (storeIds.length === 0) return [];
    return this.stores.findManyByIds(storeIds);
  }

  async rename(storeId: string, name: string): Promise<StoreRecord> {
    return this.stores.rename(storeId, name);
  }

  /** For checkout: see StoresRepository.nextOrderNumber (locks the store row until commit). */
  nextOrderNumber(tx: TenantTx, storeId: string): Promise<number> {
    return this.stores.nextOrderNumber(tx, storeId);
  }

  async slugAvailability(tx: TenantTx, slug: string): Promise<SlugAvailability> {
    if (isReservedSlug(slug)) return 'reserved';
    return (await this.stores.slugExists(tx, slug)) ? 'taken' : 'available';
  }

  /**
   * Creates the store, or answers why not. After `'taken'` the transaction is unusable (Postgres
   * stops a transaction at its first error), so the caller must end it, e.g. by throwing.
   */
  async create(
    tx: TenantTx,
    data: Omit<StoreRecord, 'id'>,
  ): Promise<{ store: StoreRecord } | { unavailable: Exclude<SlugAvailability, 'available'> }> {
    if (isReservedSlug(data.slug)) return { unavailable: 'reserved' };
    const store = await this.stores.insert(tx, data);
    return store ? { store } : { unavailable: 'taken' };
  }
}

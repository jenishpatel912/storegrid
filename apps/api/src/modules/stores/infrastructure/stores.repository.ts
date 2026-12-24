import { Inject, Injectable } from '@nestjs/common';
import type { PrismaClient } from '../../../generated/prisma/client.js';
import { PRISMA } from '../../../platform/database/prisma.js';
import { uniqueViolation } from '../../../platform/database/prisma-errors.js';
import type { TenantTx } from '../../../platform/database/tenant-db.js';

export interface StoreRecord {
  id: string;
  slug: string;
  name: string;
  currency: string;
}

const STORE_FIELDS = { id: true, slug: true, name: true, currency: true } as const;

/** The only code that queries `stores` (module rule 2). No RLS: a store's slug and name are public. */
@Injectable()
export class StoresRepository {
  constructor(@Inject(PRISMA) private readonly prisma: PrismaClient) {}

  async findById(id: string): Promise<StoreRecord | null> {
    return this.prisma.store.findUnique({ where: { id }, select: STORE_FIELDS });
  }

  async findManyByIds(ids: string[]): Promise<StoreRecord[]> {
    return this.prisma.store.findMany({ where: { id: { in: ids } }, select: STORE_FIELDS });
  }

  async rename(id: string, name: string): Promise<StoreRecord> {
    return this.prisma.store.update({ where: { id }, data: { name }, select: STORE_FIELDS });
  }

  async slugExists(tx: TenantTx, slug: string): Promise<boolean> {
    return (await tx.store.count({ where: { slug } })) > 0;
  }

  /** The new store, or `null` if the slug was taken in the meantime (see `uniqueViolation`). */
  async insert(tx: TenantTx, data: Omit<StoreRecord, 'id'>): Promise<StoreRecord | null> {
    try {
      return await tx.store.create({ data, select: STORE_FIELDS });
    } catch (error) {
      if (uniqueViolation(error) === 'stores_slug_key') return null;
      throw error;
    }
  }
}

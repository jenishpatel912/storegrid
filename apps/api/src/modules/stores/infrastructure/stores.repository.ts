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

  async findBySlug(slug: string): Promise<StoreRecord | null> {
    return this.prisma.store.findUnique({ where: { slug }, select: STORE_FIELDS });
  }

  async findManyByIds(ids: string[]): Promise<StoreRecord[]> {
    return this.prisma.store.findMany({ where: { id: { in: ids } }, select: STORE_FIELDS });
  }

  /**
   * One page of all stores, oldest first, for platform staff. Cursor paging: "the next `take`
   * stores after this id". Uses the primary key index, so page 1000 costs the same as page 1
   * (OFFSET would read and throw away every row before the page). UUIDv7 ids sort by creation time.
   */
  async listPage(
    tx: TenantTx,
    page: { after?: string; take: number },
  ): Promise<(StoreRecord & { createdAt: Date })[]> {
    return tx.store.findMany({
      where: page.after ? { id: { gt: page.after } } : {},
      orderBy: { id: 'asc' },
      take: page.take,
      select: { ...STORE_FIELDS, createdAt: true },
    });
  }

  async rename(id: string, name: string): Promise<StoreRecord> {
    return this.prisma.store.update({ where: { id }, data: { name }, select: STORE_FIELDS });
  }

  async slugExists(tx: TenantTx, slug: string): Promise<boolean> {
    return (await tx.store.count({ where: { slug } })) > 0;
  }

  /**
   * The store's next order number (#1001, #1002, ...), counted up in one statement. The UPDATE
   * locks the store's row until the transaction ends, so two checkouts get different numbers, and
   * a rolled-back checkout gives its number back (no gaps). Checkout calls this last, to hold the
   * lock as briefly as possible (Step 12 plan, "Is this a bottleneck?").
   */
  async nextOrderNumber(tx: TenantTx, storeId: string): Promise<number> {
    const rows = await tx.$queryRaw<{ number: number }[]>`
      UPDATE stores SET next_order_number = next_order_number + 1
      WHERE id = ${storeId}::uuid
      RETURNING next_order_number - 1 AS number`;
    const number = rows[0]?.number;
    if (number === undefined) throw new Error(`Store ${storeId} not found for an order number`);
    return number;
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

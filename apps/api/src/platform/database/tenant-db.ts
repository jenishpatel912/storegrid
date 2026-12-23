import { Inject, Injectable } from '@nestjs/common';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { PRISMA } from './prisma.js';
import { StoreContext } from './store-context.js';

/** The database handle inside a TenantDb transaction. Only valid until the callback returns. */
export type TenantTx = Prisma.TransactionClient;

export interface TenantTxOptions {
  /** Needed by a few use cases (e.g. checkout). Default: Postgres's READ COMMITTED. */
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Longest the transaction may run, in ms. Short transactions keep connections free. */
  timeout?: number;
}

export class MissingStoreContextError extends Error {
  constructor() {
    super(
      'No store in the request context. Store data can only be read or written for a known store.',
    );
  }
}

export class MissingUserContextError extends Error {
  constructor() {
    super('No user in the request context.');
  }
}

/**
 * The only way modules reach store tables (Step 4 plan, section 4).
 *
 * Every call is one transaction that first tells Postgres who is asking:
 *   set_config('app.store_id', ..., true)   -- true = for this transaction only
 * so Row-Level Security shows and accepts only that store's rows. When the transaction ends the
 * setting is gone, so the pooled connection cannot carry it into another request.
 */
@Injectable()
export class TenantDb {
  constructor(
    @Inject(PRISMA) private readonly prisma: PrismaClient,
    private readonly context: StoreContext,
  ) {}

  /** One use case in the current store: `tenantDb.run(tx => tx.product.findMany())`. */
  run<T>(fn: (tx: TenantTx) => Promise<T>, options?: TenantTxOptions): Promise<T> {
    const storeId = this.context.storeId;
    if (!storeId) return Promise.reject(new MissingStoreContextError());
    return this.transaction(storeId, this.context.userId, fn, options);
  }

  /**
   * For the few reads that span stores but belong to one person, e.g. "which stores am I in?"
   * (R4). No store is set, so store tables show only what a policy allows for this user.
   */
  runForCurrentUser<T>(fn: (tx: TenantTx) => Promise<T>, options?: TenantTxOptions): Promise<T> {
    const userId = this.context.userId;
    if (!userId) return Promise.reject(new MissingUserContextError());
    return this.transaction(undefined, userId, fn, options);
  }

  private transaction<T>(
    storeId: string | undefined,
    userId: string | undefined,
    fn: (tx: TenantTx) => Promise<T>,
    options: TenantTxOptions = {},
  ): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        // Parameters ($1, $2), never string concatenation: no SQL injection possible.
        await tx.$executeRaw`SELECT set_config('app.store_id', ${storeId ?? ''}, true),
                                    set_config('app.user_id', ${userId ?? ''}, true)`;
        return fn(tx);
      },
      { timeout: 10_000, ...options },
    );
  }
}

import { Inject, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { Prisma, PrismaClient } from '../../generated/prisma/client.js';
import { PRISMA } from './prisma.js';
import { transactionStartTimedOut } from './prisma-errors.js';
import { StoreContext } from './store-context.js';

/** The database handle inside a TenantDb transaction. Only valid until the callback returns. */
export type TenantTx = Prisma.TransactionClient;

export interface TenantTxOptions {
  /** Needed by a few use cases (e.g. checkout). Default: Postgres's READ COMMITTED. */
  isolationLevel?: Prisma.TransactionIsolationLevel;
  /** Longest the transaction may run, in ms. Short transactions keep connections free. */
  timeout?: number;
}

/**
 * Too many requests at once: every database connection stayed busy, so this one could not start.
 * A 503 with Retry-After (set by the error filter) says "try again in a moment", which a client
 * can do safely for reads and for checkout (its Idempotency-Key). A 500 would say "a bug".
 */
export class DatabaseBusyException extends ServiceUnavailableException {
  constructor() {
    super('The service is busy. Please try again in a moment.');
  }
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

  /**
   * For work on platform tables only (users, platform_members), such as making the first Super
   * Admin. No store and no user are set, so every store table shows nothing: it fails closed.
   */
  runOnPlatform<T>(fn: (tx: TenantTx) => Promise<T>, options?: TenantTxOptions): Promise<T> {
    return this.transaction(undefined, undefined, fn, options);
  }

  /**
   * Creating a store (Step 4 plan, section 5): the store does not exist yet, so no store can be set.
   * `fn` starts with no store (only platform tables such as users and stores are usable), creates
   * the store, then calls `enterStore(newId)` once; from then on the same transaction works in the
   * new store, so its roles and first membership are created under Row-Level Security like any
   * other store data. All of it commits together, or none of it does.
   */
  runForNewStore<T>(
    fn: (tx: TenantTx, enterStore: (storeId: string) => Promise<void>) => Promise<T>,
    options?: TenantTxOptions,
  ): Promise<T> {
    return this.transaction(
      undefined,
      this.context.userId,
      (tx) => {
        let entered = false;
        const enterStore = async (storeId: string) => {
          // Once only: switching stores in the middle of a transaction would mix two stores.
          if (entered) throw new Error('enterStore may be called only once per transaction.');
          entered = true;
          await tx.$executeRaw`SELECT set_config('app.store_id', ${storeId}, true)`;
        };
        return fn(tx, enterStore);
      },
      options,
    );
  }

  private transaction<T>(
    storeId: string | undefined,
    userId: string | undefined,
    fn: (tx: TenantTx) => Promise<T>,
    options: TenantTxOptions = {},
  ): Promise<T> {
    return this.prisma
      .$transaction(
        async (tx) => {
          // Parameters ($1, $2), never string concatenation: no SQL injection possible.
          await tx.$executeRaw`SELECT set_config('app.store_id', ${storeId ?? ''}, true),
                                    set_config('app.user_id', ${userId ?? ''}, true)`;
          return fn(tx);
        },
        { timeout: 10_000, ...options },
      )
      .catch((error: unknown) => {
        if (transactionStartTimedOut(error)) throw new DatabaseBusyException();
        throw error;
      });
  }
}

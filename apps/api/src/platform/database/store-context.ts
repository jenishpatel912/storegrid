import { Injectable } from '@nestjs/common';
import { ClsService, type ClsStore } from 'nestjs-cls';
import { z } from 'zod';

/** What we keep per request (or per job), without passing it through every function. */
export interface RequestContext extends ClsStore {
  storeId?: string;
  userId?: string;
}

// Postgres casts these settings to uuid inside the RLS policy. Rejecting anything else here
// gives a clear error in our code instead of a cast error deep inside a query.
const uuid = z.uuid();

/**
 * The current store and user for this request, held in AsyncLocalStorage (via nestjs-cls).
 * Think of it as a per-request global: set once (by middleware / guards), read anywhere later.
 * Each request has its own copy, even when thousands run at the same time.
 */
@Injectable()
export class StoreContext {
  constructor(private readonly cls: ClsService<RequestContext>) {}

  get storeId(): string | undefined {
    return this.cls.isActive() ? this.cls.get('storeId') : undefined;
  }

  get userId(): string | undefined {
    return this.cls.isActive() ? this.cls.get('userId') : undefined;
  }

  /** The store a guard checked for this request. Throws if none was set (a missing guard). */
  requireStoreId(): string {
    const storeId = this.storeId;
    if (!storeId)
      throw new Error('No store in the request context: is the route missing a store guard?');
    return storeId;
  }

  setStore(storeId: string): void {
    this.cls.set('storeId', uuid.parse(storeId));
  }

  setUser(userId: string): void {
    this.cls.set('userId', uuid.parse(userId));
  }

  /**
   * Runs `fn` in a fresh context, for work that is not an HTTP request (tests, background jobs).
   * HTTP requests get their context from the nestjs-cls middleware.
   */
  run<T>(values: { storeId?: string; userId?: string }, fn: () => Promise<T>): Promise<T> {
    return this.cls.run(async () => {
      if (values.storeId) this.setStore(values.storeId);
      if (values.userId) this.setUser(values.userId);
      return fn();
    });
  }
}

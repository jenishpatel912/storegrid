import { PrismaPg } from '@prisma/adapter-pg';
import type { Pool } from 'pg';
import { PrismaClient } from '../../generated/prisma/client.js';

/**
 * Injection token for the Prisma client.
 *
 * Use it directly ONLY for platform tables (users, stores, sessions, platform_*), which have no
 * Row-Level Security. Store tables go through TenantDb, which sets the current store first.
 */
export const PRISMA = Symbol('PRISMA');

/** Prisma on top of our shared pg pool: one set of connections for the whole API. */
export function createPrismaClient(pool: Pool): PrismaClient {
  return new PrismaClient({ adapter: new PrismaPg(pool) });
}

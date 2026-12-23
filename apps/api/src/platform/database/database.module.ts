import { Inject, Logger, Module, type OnApplicationShutdown } from '@nestjs/common';
import { Pool } from 'pg';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import type { PrismaClient } from '../../generated/prisma/client.js';
import { createPrismaClient, PRISMA } from './prisma.js';
import { StoreContext } from './store-context.js';
import { TenantDb } from './tenant-db.js';

/** Injection token for the shared Postgres connection pool. */
export const PG_POOL = Symbol('PG_POOL');

const logger = new Logger('Database');

function createPool(env: Env): Pool {
  const pool = new Pool({
    connectionString: env.DATABASE_URL,
    // A few reused connections serve many requests; opening one per request is slow.
    max: 10,
    // Fail fast when the database is unreachable instead of hanging the request.
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
    // Shows up in Postgres (pg_stat_activity), so we can see which app holds which connection.
    application_name: 'storegrid-api',
  });
  // An idle connection can break (database restart, network). Without this listener the
  // 'error' event would crash the whole process.
  pool.on('error', (error) => logger.error(`Idle database connection failed: ${error.message}`));
  return pool;
}

@Module({
  providers: [
    { provide: PG_POOL, inject: [ENV], useFactory: createPool },
    { provide: PRISMA, inject: [PG_POOL], useFactory: createPrismaClient },
    StoreContext,
    TenantDb,
  ],
  // PRISMA: platform tables only. Store tables: TenantDb (see prisma.ts and tenant-db.ts).
  exports: [PG_POOL, PRISMA, StoreContext, TenantDb],
})
export class DatabaseModule implements OnApplicationShutdown {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(PRISMA) private readonly prisma: PrismaClient,
  ) {}

  // On shutdown (deploy, Ctrl+C), close connections cleanly instead of cutting them.
  async onApplicationShutdown(): Promise<void> {
    await this.prisma.$disconnect();
    await this.pool.end();
  }
}

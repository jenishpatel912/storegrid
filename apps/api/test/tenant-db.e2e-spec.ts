import { Test, type TestingModule } from '@nestjs/testing';
import { ClsModule } from 'nestjs-cls';
import { AppConfigModule } from '../src/config/config.module.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { DatabaseModule } from '../src/platform/database/database.module.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import {
  MissingStoreContextError,
  MissingUserContextError,
  TenantDb,
} from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

const STORE_A = '0190a000-0000-7000-8000-00000000000a';
const STORE_B = '0190b000-0000-7000-8000-00000000000b';
const USER = '0190c000-0000-7000-8000-0000000000aa';

/** Reads the two settings RLS uses, as Postgres sees them inside the transaction. */
const readSettings = (tx: Parameters<Parameters<TenantDb['run']>[0]>[0]) =>
  tx.$queryRaw<[{ store: string; user: string }]>`
    SELECT current_setting('app.store_id', true) AS store, current_setting('app.user_id', true) AS user`;

describe('TenantDb (real Postgres, as app_user)', () => {
  let moduleRef: TestingModule;
  let tenantDb: TenantDb;
  let context: StoreContext;
  let prisma: PrismaClient;

  beforeAll(async () => {
    await resetTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, ClsModule.forRoot({ global: true }), DatabaseModule],
    }).compile();
    await moduleRef.init();
    tenantDb = moduleRef.get(TenantDb);
    context = moduleRef.get(StoreContext);
    prisma = moduleRef.get(PRISMA);
    // Stores have no RLS: created directly, as the sign-up flow will.
    await prisma.store.createMany({
      data: [
        { id: STORE_A, slug: 'acme', name: 'Acme', currency: 'USD' },
        { id: STORE_B, slug: 'bolt', name: 'Bolt', currency: 'USD' },
      ],
    });
  });

  afterAll(async () => {
    await moduleRef.close();
    await resetTestDatabase();
  });

  it('refuses to run without a store, before touching the database', async () => {
    await context.run({}, async () => {
      await expect(tenantDb.run(async () => 'never')).rejects.toBeInstanceOf(
        MissingStoreContextError,
      );
    });
  });

  it('tells Postgres the current store and user inside the transaction', async () => {
    const settings = await context.run({ storeId: STORE_A, userId: USER }, () =>
      tenantDb.run(readSettings),
    );
    expect(settings).toEqual([{ store: STORE_A, user: USER }]);
  });

  it('rejects a store id that is not a UUID', async () => {
    await context.run({}, async () => {
      expect(() => context.setStore("x'; DROP TABLE products; --")).toThrow();
    });
  });

  it('shows each store only its own rows, through Row-Level Security', async () => {
    await context.run({ storeId: STORE_A }, () =>
      tenantDb.run((tx) =>
        tx.product.create({ data: { storeId: STORE_A, title: 'Acme mug', slug: 'mug' } }),
      ),
    );
    await context.run({ storeId: STORE_B }, () =>
      tenantDb.run((tx) =>
        tx.product.create({ data: { storeId: STORE_B, title: 'Bolt mug', slug: 'mug' } }),
      ),
    );

    // findMany() with no filter at all: RLS does the filtering.
    const seenByA = await context.run({ storeId: STORE_A }, () =>
      tenantDb.run((tx) => tx.product.findMany()),
    );
    const seenByB = await context.run({ storeId: STORE_B }, () =>
      tenantDb.run((tx) => tx.product.findMany()),
    );
    expect(seenByA.map((p) => p.title)).toEqual(['Acme mug']);
    expect(seenByB.map((p) => p.title)).toEqual(['Bolt mug']);
  });

  it('leaves no store setting behind on the pooled connection', async () => {
    await context.run({ storeId: STORE_A, userId: USER }, () => tenantDb.run(readSettings));
    // Then use the pool WITHOUT TenantDb (which would overwrite the settings anyway).
    // The pool has 10 connections; 20 parallel queries make sure the one just used is among them.
    const results = await Promise.all(
      Array.from(
        { length: 20 },
        () => prisma.$queryRaw<[{ store: string | null; user: string | null }]>`
          SELECT current_setting('app.store_id', true) AS store,
                 current_setting('app.user_id', true) AS user`,
      ),
    );
    for (const [row] of results) {
      expect(row.store ?? '').toBe('');
      expect(row.user ?? '').toBe('');
    }
  });

  it('runForCurrentUser needs a user', async () => {
    await context.run({}, async () => {
      await expect(tenantDb.runForCurrentUser(async () => 'never')).rejects.toBeInstanceOf(
        MissingUserContextError,
      );
    });
  });

  it('runOnPlatform sets no store and no user, even inside a request that has both', async () => {
    // Runs after the RLS test above, so both stores have a product that must stay hidden.
    const seen = await context.run({ storeId: STORE_A, userId: USER }, () =>
      tenantDb.runOnPlatform(async (tx) => ({
        settings: await readSettings(tx),
        products: await tx.product.count(),
        stores: await tx.store.count(), // a platform table: usable
      })),
    );
    expect(seen).toEqual({ settings: [{ store: '', user: '' }], products: 0, stores: 2 });
  });

  describe('runForNewStore', () => {
    it('starts with no store, then works in the new store after enterStore', async () => {
      const [before, after] = await tenantDb.runForNewStore(async (tx, enterStore) => {
        const first = await readSettings(tx);
        await enterStore(STORE_A);
        return [first, await readSettings(tx)];
      });
      expect(before[0]).toMatchObject({ store: '' });
      expect(after[0]).toMatchObject({ store: STORE_A });
    });

    it('allows entering a store only once per transaction', async () => {
      await expect(
        tenantDb.runForNewStore(async (_tx, enterStore) => {
          await enterStore(STORE_A);
          await enterStore(STORE_B);
        }),
      ).rejects.toThrow(/only once/);
    });
  });
});

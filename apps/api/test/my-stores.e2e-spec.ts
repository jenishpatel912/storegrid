// "Which stores am I in, and what may I do there?" (Step 8, piece 8.2; requirement R4).
// Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import { STORE_PERMISSIONS } from '../src/modules/access/domain/permissions.js';
import type { MyStore } from '../src/modules/identity/application/my-stores.service.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { type TenantTx, TenantDb } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Merchant {
  token: string;
  userId: string;
  storeId: string;
}

describe('GET /me/stores', () => {
  let app: INestApplication<App>;
  let ana: Merchant; // owns acme
  let sam: Merchant; // owns his own shop, and is Staff at acme
  let bob: Merchant; // owns bolt

  const http = () => request(app.getHttpServer());
  const myStores = async (person: Merchant) => {
    const res = await http()
      .get('/me/stores')
      .set('Authorization', `Bearer ${person.token}`)
      .expect(200);
    return (res.body as { stores: MyStore[] }).stores;
  };

  async function merchant(name: string): Promise<Merchant> {
    const res = await http()
      .post('/auth/signup')
      .send({
        email: `${name}@example.com`,
        password: 'a long passphrase',
        storeName: `${name} shop`,
        storeSlug: `${name}-shop`,
        currency: 'USD',
      })
      .expect(201);
    const body = res.body as { accessToken: string; user: { id: string }; store: { id: string } };
    return { token: body.accessToken, userId: body.user.id, storeId: body.store.id };
  }

  /** Runs `fn` the way the app does: in one store, or (no storeId) as one user across stores. */
  const db = <T>(
    context: { storeId?: string; userId?: string },
    fn: (tx: TenantTx) => Promise<T>,
  ) =>
    app
      .get(StoreContext)
      .run(context, () =>
        context.storeId ? app.get(TenantDb).run(fn) : app.get(TenantDb).runForCurrentUser(fn),
      );

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();

    ana = await merchant('ana');
    sam = await merchant('sam');
    bob = await merchant('bob');
    // Acme takes Sam on as Staff (invitations come in Step 9; here directly).
    await db({ storeId: ana.storeId }, async (tx) => {
      const staff = await tx.role.findFirstOrThrow({ where: { name: 'Staff' } });
      await tx.membership.create({
        data: { storeId: ana.storeId, userId: sam.userId, roleId: staff.id },
      });
    });
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  it('a new merchant sees their one store, as Owner with every permission', async () => {
    expect(await myStores(bob)).toEqual([
      {
        id: bob.storeId,
        slug: 'bob-shop',
        name: 'bob shop',
        role: { name: 'Owner', permissions: [...STORE_PERMISSIONS].sort() },
      },
    ]);
  });

  it('someone in two stores sees both, with their own role in each, oldest first', async () => {
    const stores = await myStores(sam);
    expect(stores.map((s) => [s.slug, s.role.name])).toEqual([
      ['sam-shop', 'Owner'],
      ['ana-shop', 'Staff'],
    ]);
    expect(stores[1]?.role.permissions).toEqual([
      'orders:read',
      'orders:write',
      'products:read',
      'products:write',
    ]);
  });

  it("never shows a store you are not in, nor other people's memberships", async () => {
    // Ana's store has two members (Ana, Sam), but Ana sees only her own membership.
    expect((await myStores(ana)).map((s) => s.slug)).toEqual(['ana-shop']);
    expect((await myStores(bob)).map((s) => s.slug)).toEqual(['bob-shop']);
  });

  it('the database shows a user only the roles they hold, not every role in their stores', async () => {
    // With no store set, the new read rule lets Sam see his Owner role and his Staff role at Acme;
    // Acme's Owner role, and every other store's roles, stay hidden.
    const roles = await db({ userId: sam.userId }, (tx) =>
      tx.role.findMany({ select: { storeId: true, name: true } }),
    );
    expect(roles).toHaveLength(2);
    expect(roles).toEqual(
      expect.arrayContaining([
        { storeId: sam.storeId, name: 'Owner' },
        { storeId: ana.storeId, name: 'Staff' },
      ]),
    );
    // And only the permissions of those two roles.
    const grants = await db({ userId: sam.userId }, (tx) => tx.rolePermission.count());
    expect(grants).toBe(STORE_PERMISSIONS.length + 4);
  });

  it('the read rule is read-only: a user cannot change their own role from outside the store', async () => {
    const changed = await db({ userId: sam.userId }, (tx) =>
      tx.rolePermission.deleteMany({ where: { storeId: ana.storeId } }),
    );
    expect(changed.count).toBe(0);
  });

  it('once removed from a store, it is gone from the list at once', async () => {
    await db({ storeId: ana.storeId }, (tx) =>
      tx.membership.delete({
        where: { storeId_userId: { storeId: ana.storeId, userId: sam.userId } },
      }),
    );
    expect((await myStores(sam)).map((s) => s.slug)).toEqual(['sam-shop']);
  });
});

// "May this person do this, in this store?" (Step 8, piece 8.1; Step 5 plan, section 4).
// Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import {
  PLATFORM_PERMISSIONS,
  STORE_PERMISSIONS,
} from '../src/modules/access/domain/permissions.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Person {
  token: string;
  userId: string;
}

describe('store permissions', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let ana: Person; // owns acme
  let sam: Person; // staff at acme (and owns a store of his own)
  let bob: Person; // owns bolt
  let acme: string;
  let bolt: string;

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => ({
    get: (path: string) => http().get(path).set('Authorization', `Bearer ${person.token}`),
    patch: (path: string, body: object) =>
      http().patch(path).set('Authorization', `Bearer ${person.token}`).send(body),
  });

  /** Signs a merchant up with their own store. */
  async function merchant(name: string): Promise<Person & { storeId: string }> {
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

  /** Runs `fn` inside `storeId`, the way the app does (TenantDb, RLS on). */
  const inStore = <T>(storeId: string, fn: Parameters<TenantDb['run']>[0]) =>
    app.get(StoreContext).run({ storeId }, () => app.get(TenantDb).run(fn)) as Promise<T>;

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);

    const a = await merchant('ana');
    const b = await merchant('bob');
    const s = await merchant('sam');
    [ana, bob, sam, acme, bolt] = [a, b, s, a.storeId, b.storeId];

    // Ana's store takes Sam on as Staff (invitations come in Step 9; here directly).
    await inStore(acme, async (tx) => {
      const staff = await tx.role.findFirstOrThrow({ where: { name: 'Staff' } });
      return tx.membership.create({
        data: { storeId: acme, userId: sam.userId, roleId: staff.id },
      });
    });
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  it('the permission list in code is exactly the permissions table', async () => {
    const rows = await prisma.permission.findMany({ select: { key: true, scope: true } });
    const inDb = (scope: string) =>
      rows
        .filter((r) => r.scope === scope)
        .map((r) => r.key)
        .sort();
    expect(inDb('store')).toEqual([...STORE_PERMISSIONS].sort());
    expect(inDb('platform')).toEqual([...PLATFORM_PERMISSIONS].sort());
  });

  describe('any member: GET /stores/{storeId}', () => {
    it('the owner and staff can read their store', async () => {
      await as(ana).get(`/stores/${acme}`).expect(200);
      const res = await as(sam).get(`/stores/${acme}`).expect(200);
      expect(res.body).toMatchObject({ id: acme, slug: 'ana-shop' });
    });

    it("someone from another store gets 403, the same answer as for a store that doesn't exist", async () => {
      const otherStore = await as(bob).get(`/stores/${acme}`).expect(403);
      const noStore = await as(bob).get('/stores/01a2a2fc-7b90-7ef4-b288-e8afef5f1f58').expect(403);
      const detail = (res: request.Response) => (res.body as ProblemDetails).detail;
      expect(detail(otherStore)).toBe(detail(noStore));
    });

    it('a store id that is not a UUID → 400', async () => {
      await as(ana).get('/stores/acme').expect(400);
    });
  });

  describe('a permission: PATCH /stores/{storeId} needs store:settings', () => {
    it('the owner (all permissions) can rename the store', async () => {
      const res = await as(ana).patch(`/stores/${acme}`, { name: 'Acme Mugs' }).expect(200);
      expect(res.body).toMatchObject({ id: acme, name: 'Acme Mugs' });
    });

    it('staff (products and orders only) get 403, and nothing changes', async () => {
      await as(sam).patch(`/stores/${acme}`, { name: 'Sam was here' }).expect(403);
      const store = await prisma.store.findUniqueOrThrow({ where: { id: acme } });
      expect(store.name).not.toBe('Sam was here');
    });

    it("an owner of one store cannot rename another owner's store", async () => {
      await as(bob).patch(`/stores/${acme}`, { name: 'Bolt took over' }).expect(403);
    });

    it('renaming one store leaves every other store unchanged', async () => {
      await as(ana).patch(`/stores/${acme}`, { name: 'Acme Again' }).expect(200);
      const other = await prisma.store.findUniqueOrThrow({ where: { id: bolt } });
      expect(other.name).toBe('bob shop');
    });

    it('the permission is checked before the body: an invalid body from staff → 403, not 400', async () => {
      await as(sam).patch(`/stores/${acme}`, { name: '' }).expect(403);
      await as(ana).patch(`/stores/${acme}`, { name: '' }).expect(400);
    });
  });

  it('checked live: removed from the store → 403 at once, with the same still-valid token', async () => {
    await as(sam).get(`/stores/${acme}`).expect(200);
    await inStore(acme, (tx) =>
      tx.membership.delete({ where: { storeId_userId: { storeId: acme, userId: sam.userId } } }),
    );
    await as(sam).get(`/stores/${acme}`).expect(403);
  });
});

// StoreGrid staff looking at stores (Step 8, piece 8.4; R15). Against the real Postgres.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { AuditLog } from '../src/modules/audit/application/audit-log.service.js';
import { SuperAdminSeedService } from '../src/modules/identity/application/super-admin-seed.service.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { resetTestDatabase } from './helpers/database.js';

const PASSWORD = 'a long passphrase';

interface Person {
  token: string;
  userId: string;
}
interface AdminPage {
  stores: { id: string; slug: string; createdAt: string }[];
  nextCursor: string | null;
}

describe('admin: stores', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let ana: Person & { storeId: string }; // owns acme
  let admin: Person; // the Super Admin
  let sue: Person; // platform staff with a role that has no permissions yet

  const http = () => request(app.getHttpServer());
  const get = (person: Person, path: string) =>
    http().get(path).set('Authorization', `Bearer ${person.token}`);
  const auditRows = (action: string) => prisma.auditLog.findMany({ where: { action } });

  async function signIn(email: string): Promise<Person> {
    const res = await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const me = await get({ token, userId: '' }, '/me').expect(200);
    return { token, userId: (me.body as { id: string }).id };
  }

  async function merchant(name: string) {
    const res = await http()
      .post('/auth/signup')
      .send({
        email: `${name}@example.com`,
        password: PASSWORD,
        storeName: `${name} shop`,
        storeSlug: `${name}-shop`,
        currency: 'USD',
      })
      .expect(201);
    const body = res.body as { accessToken: string; user: { id: string }; store: { id: string } };
    return { token: body.accessToken, userId: body.user.id, storeId: body.store.id };
  }

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);

    ana = await merchant('ana');
    await merchant('bob');
    await app.get(SuperAdminSeedService).seed({ email: 'admin@example.com', password: PASSWORD });
    admin = await signIn('admin@example.com');

    // Sue: platform staff with a "Support" role that has no permissions (yet).
    await merchant('sue');
    sue = await signIn('sue@example.com');
    // platform_roles survives resetTestDatabase (it holds the migration's Super Admin role), so
    // this test removes its own role in afterAll; deleteMany first in case a crashed run left it.
    await prisma.platformRole.deleteMany({ where: { name: 'Support' } });
    const support = await prisma.platformRole.create({ data: { name: 'Support' } });
    await prisma.platformMember.create({
      data: { userId: sue.userId, roleId: support.id, invitedById: admin.userId },
    });
  });
  afterAll(async () => {
    await resetTestDatabase(); // platform_members first: the role is still assigned until then
    await prisma.platformRole.deleteMany({ where: { name: 'Support' } });
    await app.close();
  });

  describe('who may call /admin', () => {
    it('a store Owner gets 403: owning a store is not working for StoreGrid', async () => {
      await get(ana, '/admin/stores').expect(403);
      await get(ana, `/admin/stores/${ana.storeId}`).expect(403);
    });

    it('platform staff without stores:read get 403; once their role has it, 200 at once', async () => {
      await get(sue, '/admin/stores').expect(403);
      const support = await prisma.platformRole.findUniqueOrThrow({ where: { name: 'Support' } });
      await prisma.platformRolePermission.create({
        data: { roleId: support.id, permissionKey: 'stores:read' },
      });
      await get(sue, '/admin/stores').expect(200); // the same token: checked live
      await prisma.platformRolePermission.deleteMany({ where: { roleId: support.id } });
      await get(sue, '/admin/stores').expect(403);
    });

    it("a Super Admin gets 403 on a store's own routes: admin access goes through /admin only", async () => {
      await get(admin, `/stores/${ana.storeId}`).expect(403);
    });
  });

  describe('GET /admin/stores/{storeId}', () => {
    it("shows the store, read through the store's own rules, and logs exactly one audit row", async () => {
      const before = (await auditRows('admin.store.read')).length;
      const res = await get(admin, `/admin/stores/${ana.storeId}`).expect(200);
      expect(res.body).toEqual({
        id: ana.storeId,
        slug: 'ana-shop',
        name: 'ana shop',
        currency: 'USD',
        memberCount: 1, // read from memberships under Row-Level Security, in this store
      });

      const rows = await auditRows('admin.store.read');
      expect(rows).toHaveLength(before + 1);
      expect(rows.at(-1)).toMatchObject({
        actorUserId: admin.userId,
        storeId: ana.storeId,
        // Links the entry to the API's log lines for the same request.
        metadata: { requestId: res.get('X-Request-Id') },
      });
    });

    it('if the audit entry cannot be written, the read fails too: no look without a record', async () => {
      const spy = vi
        .spyOn(app.get(AuditLog), 'record')
        .mockRejectedValueOnce(new Error('audit_logs is unavailable'));
      try {
        const res = await get(admin, `/admin/stores/${ana.storeId}`).expect(500);
        expect(res.body).not.toHaveProperty('slug');
      } finally {
        spy.mockRestore();
      }
    });

    it('an unknown store → 404, and nothing is logged for it; a non-UUID id → 400', async () => {
      const unknown = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';
      await get(admin, `/admin/stores/${unknown}`).expect(404);
      expect(await prisma.auditLog.count({ where: { storeId: unknown } })).toBe(0);
      await get(admin, '/admin/stores/acme').expect(400);
    });
  });

  describe('GET /admin/stores (50 per page)', () => {
    it('following nextCursor lists every store exactly once, then stops', async () => {
      // 3 stores so far, plus 100 more: 103 stores, so pages of 50, 50 and 3.
      await prisma.store.createMany({
        data: Array.from({ length: 100 }, (_, i) => ({
          slug: `store-${String(i).padStart(3, '0')}`,
          name: `Store ${i}`,
          currency: 'EUR',
        })),
      });
      const all = await prisma.store.findMany({ select: { id: true } });

      const seen: string[] = [];
      const pageSizes: number[] = [];
      let after: string | null = null;
      do {
        const path: string = after ? `/admin/stores?after=${after}` : '/admin/stores';
        const page = (await get(admin, path).expect(200)).body as AdminPage;
        seen.push(...page.stores.map((s) => s.id));
        pageSizes.push(page.stores.length);
        after = page.nextCursor;
      } while (after);

      expect(pageSizes).toEqual([50, 50, 3]);
      expect(new Set(seen).size).toBe(seen.length); // no store twice
      expect([...seen].sort()).toEqual(all.map((s) => s.id).sort()); // and none missing
    });

    it('each page is logged too', async () => {
      const before = (await auditRows('admin.stores.list')).length;
      await get(admin, '/admin/stores').expect(200);
      expect(await auditRows('admin.stores.list')).toHaveLength(before + 1);
    });

    it('a cursor that is not a store id, or an unknown parameter → 400', async () => {
      await get(admin, '/admin/stores?after=page-2').expect(400);
      await get(admin, '/admin/stores?page=2').expect(400);
    });
  });
});

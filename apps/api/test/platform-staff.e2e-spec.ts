// Platform staff (Step 13, piece 13.2; R16). Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { SuperAdminSeedService } from '../src/modules/identity/application/super-admin-seed.service.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { resetTestDatabase } from './helpers/database.js';

const PASSWORD = 'a long passphrase';
const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';

interface Person {
  token: string;
  userId: string;
}

interface StaffView {
  userId: string;
  email: string;
  role: { id: string; name: string };
  joinedAt: string;
}

describe('admin: platform staff (R16)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let admin: Person; // the seeded Super Admin
  let ana: Person & { storeId: string }; // a store Owner, not platform staff
  let superAdmin: string; // role ids
  let manager: string; // "Staff manager": platform_members:manage only
  let support: string; // "Support": stores:read only
  let counter = 0;

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => {
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${person.token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      patch: (path: string, body: object) => auth(http().patch(path)).send(body),
      delete: (path: string) => auth(http().delete(path)),
    };
  };
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;
  const roleOf = async (userId: string) =>
    (await prisma.platformMember.findUnique({ where: { userId } }))?.roleId ?? null;
  const superAdminCount = () => prisma.platformMember.count({ where: { roleId: superAdmin } });
  const auditRows = (action: string) => prisma.auditLog.findMany({ where: { action } });

  async function signIn(email: string): Promise<Person> {
    const res = await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const me = await http().get('/me').set('Authorization', `Bearer ${token}`).expect(200);
    return { token, userId: (me.body as { id: string }).id };
  }

  async function merchant(name: string): Promise<Person & { storeId: string }> {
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

  /** A new person on the platform staff with this role (invitations come in 13.3). */
  async function staff(roleId: string): Promise<Person> {
    const person = await merchant(`staff${++counter}`);
    await prisma.platformMember.create({
      data: { userId: person.userId, roleId, invitedById: admin.userId },
    });
    return person;
  }

  async function role(name: string, permissions: string[]): Promise<string> {
    const created = await prisma.platformRole.create({ data: { name } });
    await prisma.platformRolePermission.createMany({
      data: permissions.map((permissionKey) => ({ roleId: created.id, permissionKey })),
    });
    return created.id;
  }

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);

    await app.get(SuperAdminSeedService).seed({ email: 'admin@example.com', password: PASSWORD });
    admin = await signIn('admin@example.com');
    ana = await merchant('ana');
    superAdmin = (await prisma.platformRole.findFirstOrThrow({ where: { isSystem: true } })).id;
    manager = await role('Staff manager', ['platform_members:manage']);
    support = await role('Support', ['stores:read']);
  });
  afterAll(async () => {
    await resetTestDatabase();
    await app.close();
  });

  describe('GET /admin/staff', () => {
    it('lists everyone, oldest first, with email, role and join date', async () => {
      const sue = await staff(support);
      const res = await as(admin).get('/admin/staff').expect(200);
      const list = (res.body as { staff: StaffView[] }).staff;
      expect(list[0]).toStrictEqual({
        userId: admin.userId,
        email: 'admin@example.com',
        role: { id: superAdmin, name: 'Super Admin' },
        joinedAt: expect.stringMatching(/Z$/) as string,
      });
      expect(list.find((s) => s.userId === sue.userId)).toMatchObject({
        email: `staff${counter}@example.com`,
        role: { id: support, name: 'Support' },
      });
    });

    it('needs platform_members:manage: Support → 403, a store Owner → 403, no sign-in → 401', async () => {
      const sue = await staff(support);
      const mona = await staff(manager);
      await as(mona).get('/admin/staff').expect(200);
      await as(sue).get('/admin/staff').expect(403);
      await as(ana).get('/admin/staff').expect(403);
      await http().get('/admin/staff').expect(401);
    });
  });

  describe('PATCH /admin/staff/{userId}', () => {
    it('changes the role (200 with the person), writes one audit row, and works at the next request', async () => {
      const sue = await staff(support);
      await as(sue).get('/admin/staff').expect(403);
      const res = await as(admin)
        .patch(`/admin/staff/${sue.userId}`, { roleId: manager })
        .expect(200);
      expect(res.body).toMatchObject({
        userId: sue.userId,
        role: { id: manager, name: 'Staff manager' },
      });
      await as(sue).get('/admin/staff').expect(200); // the same token: checked live

      const rows = (await auditRows('platform.staff.role_changed')).filter(
        (r) => (r.metadata as { userId: string }).userId === sue.userId,
      );
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorUserId: admin.userId,
        storeId: null,
        metadata: { from: { roleId: support }, to: { roleId: manager } },
      });
    });

    it('a Staff manager cannot give Super Admin, nor touch a Super Admin or anyone above them → 403', async () => {
      const mona = await staff(manager);
      const max = await staff(manager);
      const sue = await staff(support);
      const refused = await as(mona)
        .patch(`/admin/staff/${max.userId}`, { roleId: superAdmin })
        .expect(403);
      expect(detail(refused)).toBe('You cannot grant permissions you do not have yourself.');
      await as(mona).patch(`/admin/staff/${admin.userId}`, { roleId: manager }).expect(403);
      await as(mona).delete(`/admin/staff/${admin.userId}`).expect(403);
      // Support has stores:read, which Mona lacks: she may not move Sue, not even down.
      await as(mona).patch(`/admin/staff/${sue.userId}`, { roleId: manager }).expect(403);
      await as(mona).delete(`/admin/staff/${sue.userId}`).expect(403);
      expect([await roleOf(admin.userId), await roleOf(sue.userId)]).toEqual([superAdmin, support]);
    });

    it('404 for someone who is not staff, an unknown user or an unknown role; a store role is unknown here', async () => {
      const sue = await staff(support);
      expect(
        detail(
          await as(admin).patch(`/admin/staff/${ana.userId}`, { roleId: support }).expect(404),
        ),
      ).toBe('Staff member not found.');
      await as(admin).patch(`/admin/staff/${NOBODY}`, { roleId: support }).expect(404);
      expect(
        detail(await as(admin).patch(`/admin/staff/${sue.userId}`, { roleId: NOBODY }).expect(404)),
      ).toBe('Role not found.');
      const roles = await as(ana).get(`/stores/${ana.storeId}/roles`).expect(200);
      const [owner] = (roles.body as { roles: { id: string }[] }).roles;
      await as(admin).patch(`/admin/staff/${sue.userId}`, { roleId: owner?.id }).expect(404);
      expect(await roleOf(sue.userId)).toBe(support);
    });

    it('400 for a bad id or body', async () => {
      await as(admin).patch('/admin/staff/not-a-uuid', { roleId: support }).expect(400);
      await as(admin).patch(`/admin/staff/${admin.userId}`, {}).expect(400);
      await as(admin)
        .patch(`/admin/staff/${admin.userId}`, { roleId: support, note: 'x' })
        .expect(400);
    });
  });

  describe('DELETE /admin/staff/{userId}', () => {
    it('removes someone (204, one audit row); they lose admin access at their next request', async () => {
      const sue = await staff(support);
      await as(sue).get('/admin/stores').expect(200);
      await as(admin).delete(`/admin/staff/${sue.userId}`).expect(204);
      expect(await roleOf(sue.userId)).toBeNull();
      await as(sue).get('/admin/stores').expect(403); // the same token
      const me = await as(sue).get('/me').expect(200);
      expect(me.body).toMatchObject({ isPlatformStaff: false });
      const rows = (await auditRows('platform.staff.removed')).filter(
        (r) => (r.metadata as { userId: string }).userId === sue.userId,
      );
      expect(rows).toHaveLength(1);
      await as(admin).delete(`/admin/staff/${sue.userId}`).expect(404);
    });

    it('a Staff manager may remove someone at their own level', async () => {
      const mona = await staff(manager);
      const max = await staff(manager);
      await as(mona).delete(`/admin/staff/${max.userId}`).expect(204);
    });
  });

  describe('at least one Super Admin', () => {
    it('Super Admins may demote or remove each other, but the last one stays → 409', async () => {
      const eve = await staff(superAdmin);
      await as(eve).patch(`/admin/staff/${admin.userId}`, { roleId: support }).expect(200);
      await as(eve).patch(`/admin/staff/${admin.userId}`, { roleId: superAdmin }).expect(200);
      await as(admin).delete(`/admin/staff/${eve.userId}`).expect(204);

      expect(await superAdminCount()).toBe(1);
      const demote = await as(admin)
        .patch(`/admin/staff/${admin.userId}`, { roleId: support })
        .expect(409);
      expect(detail(demote)).toBe('The platform needs at least one Super Admin.');
      await as(admin).delete(`/admin/staff/${admin.userId}`).expect(409);
      // Moving the last Super Admin to Super Admin again changes nothing and is fine.
      await as(admin).patch(`/admin/staff/${admin.userId}`, { roleId: superAdmin }).expect(200);
      expect(await roleOf(admin.userId)).toBe(superAdmin);
    });

    it('race: two Super Admins demoting each other at once → exactly one wins, one Super Admin left', async () => {
      for (let round = 0; round < 5; round++) {
        const eve = await staff(superAdmin);
        const answers = await Promise.all([
          as(admin).patch(`/admin/staff/${eve.userId}`, { roleId: support }),
          as(eve).patch(`/admin/staff/${admin.userId}`, { roleId: support }),
        ]);
        const codes = answers.map((a) => a.status);
        expect(codes.filter((c) => c === 200)).toHaveLength(1);
        // The loser waits for the lock, then is refused: 409 (last one) or 403 (no longer above).
        expect([403, 409]).toContain(codes.find((c) => c !== 200));
        expect(await superAdminCount()).toBe(1);

        // Put the platform back: the winner stays, the seeded admin must be Super Admin again.
        const winner = codes[0] === 200 ? admin : eve;
        if (winner === eve) {
          await as(eve).patch(`/admin/staff/${admin.userId}`, { roleId: superAdmin }).expect(200);
        }
        await as(admin).delete(`/admin/staff/${eve.userId}`).expect(204);
      }
    });

    it('race: two Super Admins removing each other at once → exactly one wins', async () => {
      const eve = await staff(superAdmin);
      const answers = await Promise.all([
        as(admin).delete(`/admin/staff/${eve.userId}`),
        as(eve).delete(`/admin/staff/${admin.userId}`),
      ]);
      expect(answers.map((a) => a.status).filter((c) => c === 204)).toHaveLength(1);
      expect(await superAdminCount()).toBe(1);
    });
  });
});

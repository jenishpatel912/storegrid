// Platform roles (Step 13, piece 13.1; R16). Against the real Postgres, through the real app.
import { randomBytes, randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { FieldError } from '../src/common/field-errors.exception.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PLATFORM_PERMISSIONS } from '../src/modules/access/domain/permissions.js';
import { SuperAdminSeedService } from '../src/modules/identity/application/super-admin-seed.service.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { resetTestDatabase } from './helpers/database.js';

const PASSWORD = 'a long passphrase';
const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';

interface Person {
  token: string;
  userId: string;
}

interface Role {
  id: string;
  name: string;
  isSystem: boolean;
  permissions: string[];
  memberCount?: number;
}

describe('admin: platform roles (R16)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let admin: Person; // the seeded Super Admin
  let sue: Person; // "Support": stores:read only
  let rolf: Person; // "Role editor": platform_roles:manage only
  let ana: Person; // a store Owner, not platform staff
  let supportId: string;

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => {
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${person.token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      post: (path: string, body: object) => auth(http().post(path)).send(body),
      patch: (path: string, body: object) => auth(http().patch(path)).send(body),
      delete: (path: string) => auth(http().delete(path)),
    };
  };
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;
  const errorsOf = (res: request.Response) => (res.body as { errors: FieldError[] }).errors;
  const auditRows = (action: string) =>
    prisma.auditLog.findMany({ where: { action }, orderBy: { createdAt: 'asc' } });
  const superAdminRoleId = async () =>
    (await prisma.platformRole.findFirstOrThrow({ where: { isSystem: true } })).id;

  async function signIn(email: string): Promise<Person> {
    const res = await http().post('/auth/login').send({ email, password: PASSWORD }).expect(200);
    const token = (res.body as { accessToken: string }).accessToken;
    const me = await http().get('/me').set('Authorization', `Bearer ${token}`).expect(200);
    return { token, userId: (me.body as { id: string }).id };
  }

  async function merchant(name: string): Promise<Person> {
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
    const body = res.body as { accessToken: string; user: { id: string } };
    return { token: body.accessToken, userId: body.user.id };
  }

  /** Platform staff with a role made straight in the table (the API for staff comes in 13.2). */
  async function staff(person: Person, roleName: string, permissions: string[]) {
    const role = await prisma.platformRole.create({ data: { name: roleName } });
    await prisma.platformRolePermission.createMany({
      data: permissions.map((permissionKey) => ({ roleId: role.id, permissionKey })),
    });
    await prisma.platformMember.create({
      data: { userId: person.userId, roleId: role.id, invitedById: admin.userId },
    });
    return role.id;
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
    [ana, sue, rolf] = await Promise.all([merchant('ana'), merchant('sue'), merchant('rolf')]);
    supportId = await staff(sue, 'Support', ['stores:read']);
    await staff(rolf, 'Role editor', ['platform_roles:manage']);
  });
  afterAll(async () => {
    await resetTestDatabase(); // also removes the roles this test made
    await app.close();
  });

  describe('GET /admin/permissions and GET /admin/roles', () => {
    it('lists exactly the platform permissions, with descriptions; any platform staff may read', async () => {
      const res = await as(sue).get('/admin/permissions').expect(200);
      const list = (res.body as { permissions: { key: string; description: string }[] })
        .permissions;
      expect(list.map((p) => p.key)).toEqual([...PLATFORM_PERMISSIONS].sort());
      expect(list.every((p) => p.description.length > 0)).toBe(true);
    });

    it('lists the roles, Super Admin first with every permission and its holder count', async () => {
      const res = await as(sue).get('/admin/roles').expect(200);
      const roles = (res.body as { roles: Role[] }).roles;
      expect(roles[0]).toStrictEqual({
        id: await superAdminRoleId(),
        name: 'Super Admin',
        isSystem: true,
        permissions: [...PLATFORM_PERMISSIONS].sort(),
        memberCount: 1,
      });
      expect(roles.find((r) => r.name === 'Support')).toMatchObject({
        id: supportId,
        isSystem: false,
        permissions: ['stores:read'],
        memberCount: 1,
      });
    });

    it('a store Owner gets 403 (owning a store is not working for StoreGrid); no sign-in 401', async () => {
      await as(ana).get('/admin/permissions').expect(403);
      await as(ana).get('/admin/roles').expect(403);
      await http().get('/admin/permissions').expect(401);
      await http().get('/admin/roles').expect(401);
    });
  });

  describe('POST /admin/roles', () => {
    it('creates a role (name trimmed, permissions deduplicated and sorted) and writes one audit row', async () => {
      const res = await as(admin)
        .post('/admin/roles', {
          name: '  Auditors ',
          permissions: ['stores:read', 'platform_roles:manage', 'stores:read'],
        })
        .expect(201);
      const role = res.body as Role;
      expect(role).toStrictEqual({
        id: expect.any(String) as string,
        name: 'Auditors',
        isSystem: false,
        permissions: ['platform_roles:manage', 'stores:read'],
      });
      const rows = await auditRows('platform.role.created');
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({
        actorUserId: admin.userId,
        storeId: null,
        metadata: { roleId: role.id, name: 'Auditors' },
      });
    });

    it('a name already used → 409 with the field; two creates with one name at once → one wins', async () => {
      const taken = await as(admin)
        .post('/admin/roles', { name: 'Support', permissions: ['stores:read'] })
        .expect(409);
      expect(errorsOf(taken)).toEqual([expect.objectContaining({ in: 'body', field: 'name' })]);

      const both = await Promise.all(
        [1, 2].map(() =>
          as(admin).post('/admin/roles', { name: 'Twins', permissions: ['stores:read'] }),
        ),
      );
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it('bad bodies → 400: a store permission, an empty list, an unknown field, no name', async () => {
      const store = await as(admin)
        .post('/admin/roles', { name: 'Mixed', permissions: ['orders:read'] })
        .expect(400);
      expect(errorsOf(store)).toEqual([
        expect.objectContaining({ in: 'body', field: 'permissions.0' }),
      ]);
      await as(admin).post('/admin/roles', { name: 'Empty', permissions: [] }).expect(400);
      await as(admin)
        .post('/admin/roles', { name: 'X', permissions: ['stores:read'], isSystem: true })
        .expect(400);
      await as(admin)
        .post('/admin/roles', { permissions: ['stores:read'] })
        .expect(400);
    });

    it('platform_roles:manage is needed: Support → 403, a store Owner → 403', async () => {
      await as(sue)
        .post('/admin/roles', { name: 'Mine', permissions: ['stores:read'] })
        .expect(403);
      await as(ana)
        .post('/admin/roles', { name: 'Mine', permissions: ['stores:read'] })
        .expect(403);
    });
  });

  describe('only what you have yourself', () => {
    it('a Role editor may create a role with platform_roles:manage, not with stores:read', async () => {
      await as(rolf)
        .post('/admin/roles', { name: 'Editors 2', permissions: ['platform_roles:manage'] })
        .expect(201);
      const res = await as(rolf)
        .post('/admin/roles', { name: 'Readers', permissions: ['stores:read'] })
        .expect(403);
      expect(detail(res)).toBe('You cannot grant permissions you do not have yourself.');
    });

    it('a Role editor cannot touch a role with more than they have, even to take power away', async () => {
      await as(rolf)
        .patch(`/admin/roles/${supportId}`, { permissions: ['platform_roles:manage'] })
        .expect(403);
      await as(rolf).patch(`/admin/roles/${supportId}`, { name: 'Renamed' }).expect(403);
      await as(rolf).delete(`/admin/roles/${supportId}`).expect(403);
      const support = await prisma.platformRole.findUniqueOrThrow({ where: { id: supportId } });
      expect(support.name).toBe('Support');
    });
  });

  describe('PATCH and DELETE /admin/roles/{roleId}', () => {
    let roleId: string;
    beforeEach(async () => {
      const res = await as(admin)
        .post('/admin/roles', { name: `Temp ${randomUUID()}`, permissions: ['stores:read'] })
        .expect(201);
      roleId = (res.body as Role).id;
    });

    it('renames and changes the permissions; the audit row has before and after', async () => {
      const res = await as(admin)
        .patch(`/admin/roles/${roleId}`, {
          name: 'Platform support',
          permissions: ['platform_members:manage', 'stores:read'],
        })
        .expect(200);
      expect(res.body).toStrictEqual({
        id: roleId,
        name: 'Platform support',
        isSystem: false,
        permissions: ['platform_members:manage', 'stores:read'],
      });
      const rows = await auditRows('platform.role.updated');
      expect(rows.at(-1)?.metadata).toMatchObject({
        roleId,
        before: { permissions: ['stores:read'] },
        after: {
          name: 'Platform support',
          permissions: ['platform_members:manage', 'stores:read'],
        },
      });
      await prisma.platformRole.delete({ where: { id: roleId } });
    });

    it('a change of permissions reaches the holders at their next request', async () => {
      const lee = await merchant(`lee${randomBytes(3).toString('hex')}`);
      await prisma.platformMember.create({ data: { userId: lee.userId, roleId } });
      await as(lee)
        .post('/admin/roles', { name: 'Lee made', permissions: ['stores:read'] })
        .expect(403);
      await as(admin)
        .patch(`/admin/roles/${roleId}`, { permissions: ['platform_roles:manage', 'stores:read'] })
        .expect(200);
      await as(lee)
        .post('/admin/roles', { name: 'Lee made', permissions: ['stores:read'] })
        .expect(201);
    });

    it('the Super Admin role cannot be changed or deleted → 409', async () => {
      const id = await superAdminRoleId();
      const res = await as(admin).patch(`/admin/roles/${id}`, { name: 'Boss' }).expect(409);
      expect(detail(res)).toBe('The Super Admin role cannot be changed or deleted.');
      await as(admin).delete(`/admin/roles/${id}`).expect(409);
    });

    it('deletes a role nobody holds → 204 and one audit row; then it is gone (404)', async () => {
      const before = (await auditRows('platform.role.deleted')).length;
      await as(admin).delete(`/admin/roles/${roleId}`).expect(204);
      expect(await prisma.platformRole.findUnique({ where: { id: roleId } })).toBeNull();
      expect(await auditRows('platform.role.deleted')).toHaveLength(before + 1);
      expect(detail(await as(admin).delete(`/admin/roles/${roleId}`).expect(404))).toBe(
        'Role not found.',
      );
    });

    it('a role someone holds, or a waiting invitation uses, cannot be deleted → 409', async () => {
      expect(detail(await as(admin).delete(`/admin/roles/${supportId}`).expect(409))).toBe(
        'People hold this role or are invited with it. Assign them another role first.',
      );
      await prisma.platformInvitation.create({
        data: {
          email: 'invited@example.com',
          roleId,
          invitedById: admin.userId,
          tokenHash: randomBytes(32).toString('hex'),
          expiresAt: new Date(Date.now() + 86_400_000),
        },
      });
      await as(admin).delete(`/admin/roles/${roleId}`).expect(409);
      await prisma.platformInvitation.deleteMany({ where: { roleId } });
      await as(admin).delete(`/admin/roles/${roleId}`).expect(204);
    });

    it('two edits of one role at once never mix their lists', async () => {
      const lists = [['stores:read'], ['platform_members:manage', 'platform_roles:manage']];
      await Promise.all(
        lists.map((permissions) =>
          as(admin).patch(`/admin/roles/${roleId}`, { permissions }).expect(200),
        ),
      );
      const saved = await prisma.platformRolePermission.findMany({
        where: { roleId },
        select: { permissionKey: true },
        orderBy: { permissionKey: 'asc' },
      });
      expect(lists).toContainEqual(saved.map((p) => p.permissionKey));
    });

    it('400 for an empty change or a bad id; 404 for an unknown role', async () => {
      await as(admin).patch(`/admin/roles/${roleId}`, {}).expect(400);
      await as(admin).patch('/admin/roles/not-a-uuid', { name: 'X' }).expect(400);
      await as(admin).patch(`/admin/roles/${NOBODY}`, { name: 'X' }).expect(404);
    });
  });
});

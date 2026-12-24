// Store roles (Step 9, piece 9.1; R14) and the "at or below my level" rule.
// Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { FieldError } from '../src/common/field-errors.exception.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { STORE_PERMISSIONS } from '../src/modules/access/domain/permissions.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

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

const NO_SUCH_ROLE = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';

describe('store roles', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let ana: Person; // owns acme
  let sam: Person; // Staff at acme
  let lea: Person; // "Lead" at acme: people, roles and orders, but not products or settings
  let bob: Person; // owns bolt
  let acme: string;
  let bolt: string;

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
  const roles = (storeId: string) => `/stores/${storeId}/roles`;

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
  const inStore = <T>(storeId: string, fn: (tx: TenantTx) => Promise<T>) =>
    app.get(StoreContext).run({ storeId }, () => app.get(TenantDb).run<T>(fn));

  /** Adds an existing user to acme with the named role (invitations come in 9.3). */
  const join = (userId: string, roleName: string) =>
    inStore(acme, async (tx) => {
      const role = await tx.role.findFirstOrThrow({ where: { name: roleName } });
      await tx.membership.create({ data: { storeId: acme, userId, roleId: role.id } });
    });

  const roleByName = async (name: string): Promise<Role> => {
    const res = await as(ana).get(roles(acme)).expect(200);
    const found = (res.body as { roles: Role[] }).roles.find((r) => r.name === name);
    if (!found) throw new Error(`No role ${name}`);
    return found;
  };

  const auditActions = async () =>
    (await prisma.auditLog.findMany({ where: { storeId: acme }, orderBy: { id: 'asc' } })).map(
      (row) => row.action,
    );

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
    const l = await merchant('lea');
    [ana, bob, sam, lea, acme, bolt] = [a, b, s, l, a.storeId, b.storeId];

    await join(sam.userId, 'Staff');
    await inStore(acme, async (tx) => {
      const lead = await tx.role.create({ data: { storeId: acme, name: 'Lead' } });
      await tx.rolePermission.createMany({
        data: ['members:manage', 'roles:manage', 'orders:read', 'orders:write'].map(
          (permissionKey) => ({ storeId: acme, roleId: lead.id, permissionKey }),
        ),
      });
    });
    await join(lea.userId, 'Lead');
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('GET /permissions', () => {
    it('lists every store permission with a description', async () => {
      const res = await as(sam).get('/permissions').expect(200);
      const list = (res.body as { permissions: { key: string; description: string }[] })
        .permissions;
      expect(list.map((p) => p.key)).toEqual([...STORE_PERMISSIONS].sort());
      expect(list.every((p) => p.description.length > 0)).toBe(true);
    });

    it('needs a token', async () => {
      await http().get('/permissions').expect(401);
    });
  });

  describe('GET /stores/{storeId}/roles', () => {
    it('any member sees the roles, oldest first, with how many people hold each', async () => {
      const res = await as(sam).get(roles(acme)).expect(200);
      const list = (res.body as { roles: Role[] }).roles;
      expect(list.map((r) => [r.name, r.isSystem, r.memberCount])).toEqual([
        ['Owner', true, 1],
        ['Staff', false, 1],
        ['Lead', false, 1],
      ]);
      expect(list[0]?.permissions).toEqual([...STORE_PERMISSIONS].sort());
    });

    it('someone from another store gets 403', async () => {
      await as(bob).get(roles(acme)).expect(403);
    });
  });

  describe('POST /stores/{storeId}/roles', () => {
    it('the Owner creates a role from the permission list → 201, and one audit entry', async () => {
      const before = (await auditActions()).length;
      const res = await as(ana)
        .post(roles(acme), {
          name: '  Packer ',
          permissions: ['orders:write', 'orders:read', 'orders:read'],
        })
        .expect(201);
      expect(res.body).toMatchObject({
        name: 'Packer',
        isSystem: false,
        permissions: ['orders:read', 'orders:write'],
      });
      expect(await roleByName('Packer')).toMatchObject({ memberCount: 0 });
      expect((await auditActions()).slice(before)).toEqual(['store.role.created']);
    });

    it('Staff (no roles:manage) → 403', async () => {
      await as(sam)
        .post(roles(acme), { name: 'Mine', permissions: ['orders:read'] })
        .expect(403);
    });

    it('a name the store already uses → 409 on the name field', async () => {
      const res = await as(ana)
        .post(roles(acme), { name: 'Staff', permissions: ['orders:read'] })
        .expect(409);
      expect((res.body as ProblemDetails & { errors: FieldError[] }).errors).toEqual([
        { in: 'body', field: 'name', message: 'Already used by another role.' },
      ]);
    });

    it('another store may use the same name', async () => {
      await as(bob)
        .post(roles(bolt), { name: 'Packer', permissions: ['orders:read'] })
        .expect(201);
    });

    it.each([
      ['an unknown permission', { name: 'X', permissions: ['orders:delete'] }],
      ['no permissions', { name: 'X', permissions: [] }],
      ['an empty name', { name: ' ', permissions: ['orders:read'] }],
      ['an unknown field', { name: 'X', permissions: ['orders:read'], isSystem: true }],
    ])('%s → 400', async (_, body) => {
      await as(ana).post(roles(acme), body).expect(400);
    });
  });

  describe('"at or below my level" (Lead: members, roles and orders only)', () => {
    it('Lead can create a role with permissions Lead has', async () => {
      await as(lea)
        .post(roles(acme), { name: 'Picker', permissions: ['orders:read'] })
        .expect(201);
    });

    it('Lead cannot create a role with a permission Lead lacks → 403, nothing saved, no audit', async () => {
      const before = await auditActions();
      const res = await as(lea)
        .post(roles(acme), { name: 'Boss', permissions: ['orders:read', 'store:settings'] })
        .expect(403);
      expect((res.body as ProblemDetails).detail).toBe(
        'You cannot grant permissions you do not have yourself.',
      );
      const list = (await as(ana).get(roles(acme)).expect(200)).body as { roles: Role[] };
      expect(list.roles.map((r) => r.name)).not.toContain('Boss');
      expect(await auditActions()).toEqual(before);
    });

    it('Lead cannot add a missing permission to a role → 403', async () => {
      const picker = await roleByName('Picker');
      await as(lea)
        .patch(`${roles(acme)}/${picker.id}`, { permissions: ['orders:read', 'products:write'] })
        .expect(403);
    });

    it('Lead cannot shrink or delete a role above Lead (the side of whom I touch) → 403', async () => {
      const staff = await roleByName('Staff'); // has products:*, which Lead lacks
      await as(lea)
        .patch(`${roles(acme)}/${staff.id}`, { permissions: ['orders:read'] })
        .expect(403);
      await as(lea)
        .patch(`${roles(acme)}/${staff.id}`, { name: 'Renamed' })
        .expect(403);
      await as(lea)
        .delete(`${roles(acme)}/${staff.id}`)
        .expect(403);
      // The Owner gets past the level check, and is stopped only because Sam holds the role.
      await as(ana)
        .delete(`${roles(acme)}/${staff.id}`)
        .expect(409);
      expect((await roleByName('Staff')).permissions).toContain('products:write');
    });
  });

  describe('PATCH /stores/{storeId}/roles/{roleId}', () => {
    it('renames and changes permissions → 200, audit entry with before and after', async () => {
      const packer = await roleByName('Packer');
      const res = await as(ana)
        .patch(`${roles(acme)}/${packer.id}`, { name: 'Shipper', permissions: ['orders:write'] })
        .expect(200);
      expect(res.body).toMatchObject({
        id: packer.id,
        name: 'Shipper',
        permissions: ['orders:write'],
      });
      expect(await roleByName('Shipper')).toMatchObject({ permissions: ['orders:write'] });

      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { storeId: acme, action: 'store.role.updated' },
        orderBy: { id: 'desc' },
      });
      expect(entry.metadata).toMatchObject({
        roleId: packer.id,
        before: { name: 'Packer', permissions: ['orders:read', 'orders:write'] },
        after: { name: 'Shipper', permissions: ['orders:write'] },
      });
    });

    it('a changed role applies to its holders at their next request (permissions are read live)', async () => {
      const staff = await roleByName('Staff');
      await as(sam).patch(`/stores/${acme}`, { name: 'Sam was here' }).expect(403);
      await as(ana)
        .patch(`${roles(acme)}/${staff.id}`, {
          permissions: [...staff.permissions, 'store:settings'],
        })
        .expect(200);
      await as(sam).patch(`/stores/${acme}`, { name: 'Sam was here' }).expect(200);
      await as(ana)
        .patch(`${roles(acme)}/${staff.id}`, { permissions: staff.permissions })
        .expect(200);
      await as(sam).patch(`/stores/${acme}`, { name: 'Again' }).expect(403);
    });

    it('the Owner role cannot be changed, even by the Owner → 409', async () => {
      const owner = await roleByName('Owner');
      await as(ana)
        .patch(`${roles(acme)}/${owner.id}`, { name: 'Boss' })
        .expect(409);
      await as(ana)
        .patch(`${roles(acme)}/${owner.id}`, { permissions: ['orders:read'] })
        .expect(409);
    });

    it('renaming to a name in use → 409', async () => {
      const shipper = await roleByName('Shipper');
      await as(ana)
        .patch(`${roles(acme)}/${shipper.id}`, { name: 'Staff' })
        .expect(409);
    });

    it('an empty body → 400; a role id that is not a UUID → 400; an unknown role → 404', async () => {
      const shipper = await roleByName('Shipper');
      await as(ana)
        .patch(`${roles(acme)}/${shipper.id}`, {})
        .expect(400);
      await as(ana)
        .patch(`${roles(acme)}/nope`, { name: 'X' })
        .expect(400);
      await as(ana)
        .patch(`${roles(acme)}/${NO_SUCH_ROLE}`, { name: 'X' })
        .expect(404);
    });

    it("another store's role is not found, even by that store's Owner through their own store → 404", async () => {
      const shipper = await roleByName('Shipper');
      await as(bob)
        .patch(`${roles(bolt)}/${shipper.id}`, { name: 'Mine now' })
        .expect(404);
      await as(bob)
        .patch(`${roles(acme)}/${shipper.id}`, { name: 'Mine now' })
        .expect(403);
      expect((await roleByName('Shipper')).name).toBe('Shipper');
    });

    it('two edits of one role at the same moment: each list is saved whole, never mixed', async () => {
      const shipper = await roleByName('Shipper');
      const lists = [
        ['orders:read', 'orders:write'],
        ['products:read', 'products:write'],
      ];
      for (let round = 0; round < 5; round++) {
        const results = await Promise.all(
          lists.map((permissions) =>
            as(ana).patch(`${roles(acme)}/${shipper.id}`, { permissions }),
          ),
        );
        expect(results.map((r) => r.status)).toEqual([200, 200]);
        expect(lists).toContainEqual((await roleByName('Shipper')).permissions);
      }
    });
  });

  describe('DELETE /stores/{storeId}/roles/{roleId}', () => {
    it('a role nobody holds → 204, gone, one audit entry', async () => {
      const picker = await roleByName('Picker');
      const before = (await auditActions()).length;
      await as(lea)
        .delete(`${roles(acme)}/${picker.id}`)
        .expect(204);
      const list = (await as(ana).get(roles(acme)).expect(200)).body as { roles: Role[] };
      expect(list.roles.map((r) => r.name)).not.toContain('Picker');
      expect((await auditActions()).slice(before)).toEqual(['store.role.deleted']);
    });

    it('a role someone holds → 409, and it stays', async () => {
      const lead = await roleByName('Lead');
      const res = await as(ana)
        .delete(`${roles(acme)}/${lead.id}`)
        .expect(409);
      expect((res.body as ProblemDetails).detail).toMatch(/Assign them another role first/);
      await roleByName('Lead');
    });

    it('a role a waiting invitation uses → 409', async () => {
      const shipper = await roleByName('Shipper');
      await inStore(acme, (tx) =>
        tx.storeInvitation.create({
          data: {
            storeId: acme,
            email: 'new@example.com',
            roleId: shipper.id,
            invitedById: ana.userId,
            tokenHash: 'test-hash',
            expiresAt: new Date(Date.now() + 86_400_000),
          },
        }),
      );
      await as(ana)
        .delete(`${roles(acme)}/${shipper.id}`)
        .expect(409);
      await inStore(acme, (tx) => tx.storeInvitation.deleteMany());
      await as(ana)
        .delete(`${roles(acme)}/${shipper.id}`)
        .expect(204);
    });

    it('a role given to someone while it is being deleted → 409, never a 500 (row lock)', async () => {
      const zoe = await merchant('zoe');
      const temp = (
        await as(ana)
          .post(roles(acme), { name: 'Temp', permissions: ['orders:read'] })
          .expect(201)
      ).body as Role;

      // Zoe is being given the role in a transaction that has not committed yet. The delete
      // arrives meanwhile: its row lock makes it wait, then it sees Zoe and refuses cleanly.
      let deleting: Promise<request.Response> | undefined;
      await inStore(acme, async (tx) => {
        await tx.membership.create({
          data: { storeId: acme, userId: zoe.userId, roleId: temp.id },
        });
        deleting = as(ana)
          .delete(`${roles(acme)}/${temp.id}`)
          .then((res) => res);
        await new Promise((resolve) => setTimeout(resolve, 300));
      });
      expect((await deleting)?.status).toBe(409);
      expect(await roleByName('Temp')).toMatchObject({ memberCount: 1 });
    });

    it('the Owner role → 409; an unknown role → 404; Staff (no roles:manage) → 403', async () => {
      const owner = await roleByName('Owner');
      await as(ana)
        .delete(`${roles(acme)}/${owner.id}`)
        .expect(409);
      await as(ana)
        .delete(`${roles(acme)}/${NO_SUCH_ROLE}`)
        .expect(404);
      await as(sam)
        .delete(`${roles(acme)}/${owner.id}`)
        .expect(403);
    });
  });

  it("one store's roles are invisible to another store (RLS)", async () => {
    const res = await as(bob).get(roles(bolt)).expect(200);
    expect((res.body as { roles: Role[] }).roles.map((r) => r.name)).toEqual([
      'Owner',
      'Staff',
      'Packer',
    ]);
    const seenFromBolt = await inStore(bolt, (tx) => tx.role.count({ where: { storeId: acme } }));
    expect(seenFromBolt).toBe(0);
  });
});

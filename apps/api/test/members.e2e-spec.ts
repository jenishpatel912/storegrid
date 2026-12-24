// A store's members (Step 9, piece 9.2): list, change role, remove, "always one Owner".
// Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Person {
  token: string;
  userId: string;
}

interface Member {
  userId: string;
  email: string;
  role: { id: string; name: string };
  joinedAt: string;
}

const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';

describe('store members', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let ana: Person; // Owner of acme
  let owen: Person; // second Owner of acme
  let sam: Person; // Staff at acme
  let lea: Person; // "Lead" at acme: members:manage and orders only
  let bob: Person; // Owner of bolt
  let acme: string;
  let bolt: string;
  const roleIds: Record<string, string> = {};

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => {
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${person.token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      patch: (path: string, body: object) => auth(http().patch(path)).send(body),
      delete: (path: string) => auth(http().delete(path)),
    };
  };
  const members = `/stores/{acme}/members`;
  const member = (person: Person | string) =>
    `${members.replace('{acme}', acme)}/${typeof person === 'string' ? person : person.userId}`;
  const list = () => members.replace('{acme}', acme);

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

  const inStore = <T>(storeId: string, fn: (tx: TenantTx) => Promise<T>) =>
    app.get(StoreContext).run({ storeId }, () => app.get(TenantDb).run<T>(fn));

  /** Puts `person` in acme with the named role, whatever they had (setup, not the API). */
  const setRole = (person: Person, roleName: string) =>
    inStore(acme, (tx) =>
      tx.membership.upsert({
        where: { storeId_userId: { storeId: acme, userId: person.userId } },
        create: { storeId: acme, userId: person.userId, roleId: roleIds[roleName] ?? '' },
        update: { roleId: roleIds[roleName] ?? '' },
      }),
    );

  const roleOf = async (person: Person) => {
    const res = await as(ana).get(list()).expect(200);
    return (res.body as { members: Member[] }).members.find((m) => m.userId === person.userId)?.role
      .name;
  };

  const countOwners = () =>
    inStore(acme, (tx) => tx.membership.count({ where: { role: { isSystem: true } } }));

  const lastAudit = (action: string) =>
    prisma.auditLog.findFirstOrThrow({
      where: { storeId: acme, action },
      orderBy: { id: 'desc' },
    });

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
    [ana, bob, acme, bolt] = [a, b, a.storeId, b.storeId];
    [owen, sam, lea] = await Promise.all([merchant('owen'), merchant('sam'), merchant('lea')]);

    await inStore(acme, async (tx) => {
      for (const role of await tx.role.findMany()) roleIds[role.name] = role.id;
      const custom = {
        Lead: ['members:manage', 'orders:read', 'orders:write'],
        Picker: ['orders:read'],
      };
      for (const [name, keys] of Object.entries(custom)) {
        const role = await tx.role.create({ data: { storeId: acme, name } });
        roleIds[name] = role.id;
        await tx.rolePermission.createMany({
          data: keys.map((permissionKey) => ({ storeId: acme, roleId: role.id, permissionKey })),
        });
      }
    });
    await setRole(owen, 'Owner');
    await setRole(sam, 'Staff');
    await setRole(lea, 'Lead');
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('GET /stores/{storeId}/members', () => {
    it('lists every member with email and role, longest-standing first', async () => {
      const res = await as(ana).get(list()).expect(200);
      const all = (res.body as { members: Member[] }).members;
      expect(all.map((m) => [m.email, m.role.name])).toEqual([
        ['ana@example.com', 'Owner'],
        ['owen@example.com', 'Owner'],
        ['sam@example.com', 'Staff'],
        ['lea@example.com', 'Lead'],
      ]);
      expect(all[0]).toEqual({
        userId: ana.userId,
        email: 'ana@example.com',
        role: { id: roleIds.Owner, name: 'Owner' },
        joinedAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) as string,
      });
    });

    it('needs members:manage: Lead may, Staff and other stores may not (emails are personal data)', async () => {
      await as(lea).get(list()).expect(200);
      await as(sam).get(list()).expect(403);
      await as(bob).get(list()).expect(403);
    });

    it("one store's members are not in another store's list", async () => {
      const res = await as(bob).get(`/stores/${bolt}/members`).expect(200);
      expect((res.body as { members: Member[] }).members.map((m) => m.email)).toEqual([
        'bob@example.com',
      ]);
    });
  });

  describe('PATCH /stores/{storeId}/members/{userId}', () => {
    it("the Owner changes someone's role → 200, the new role applies at once, one audit entry", async () => {
      const res = await as(ana).patch(member(sam), { roleId: roleIds.Picker }).expect(200);
      expect(res.body).toMatchObject({
        userId: sam.userId,
        email: 'sam@example.com',
        role: { id: roleIds.Picker, name: 'Picker' },
      });
      const mine = (await as(sam).get('/me/stores').expect(200)).body as {
        stores: { id: string; role: { name: string; permissions: string[] } }[];
      };
      expect(mine.stores.find((s) => s.id === acme)?.role).toEqual({
        name: 'Picker',
        permissions: ['orders:read'],
      });
      expect((await lastAudit('store.member.role_changed')).metadata).toMatchObject({
        userId: sam.userId,
        from: { name: 'Staff' },
        to: { name: 'Picker' },
      });
    });

    it('Lead may move someone between roles at or below Lead', async () => {
      await as(lea).patch(member(sam), { roleId: roleIds.Lead }).expect(200);
      await as(lea).patch(member(sam), { roleId: roleIds.Picker }).expect(200);
    });

    it('Lead cannot give a role above Lead → 403, nothing changes', async () => {
      const res = await as(lea).patch(member(sam), { roleId: roleIds.Owner }).expect(403);
      expect((res.body as ProblemDetails).detail).toBe(
        'You cannot grant permissions you do not have yourself.',
      );
      await as(lea).patch(member(sam), { roleId: roleIds.Staff }).expect(403);
      expect(await roleOf(sam)).toBe('Picker');
    });

    it('Lead cannot touch someone above Lead, even to give them less → 403', async () => {
      await as(lea).patch(member(ana), { roleId: roleIds.Picker }).expect(403);
      await setRole(sam, 'Staff'); // Staff has products:*, which Lead lacks
      await as(lea).patch(member(sam), { roleId: roleIds.Picker }).expect(403);
      expect(await roleOf(ana)).toBe('Owner');
      expect(await roleOf(sam)).toBe('Staff');
    });

    it('an unknown member, or a member of another store → 404', async () => {
      await as(ana).patch(member(NOBODY), { roleId: roleIds.Picker }).expect(404);
      await as(ana).patch(member(bob), { roleId: roleIds.Picker }).expect(404);
    });

    it("an unknown role, or another store's role → 404", async () => {
      await as(ana).patch(member(sam), { roleId: NOBODY }).expect(404);
      const boltOwner = await inStore(bolt, (tx) =>
        tx.role.findFirstOrThrow({ where: { isSystem: true } }),
      );
      await as(ana).patch(member(sam), { roleId: boltOwner.id }).expect(404);
      expect(await roleOf(sam)).toBe('Staff');
    });

    it.each([
      ['a user id that is not a UUID', 'nope', { roleId: NOBODY }],
      ['a role id that is not a UUID', null, { roleId: 'Owner' }],
      ['an unknown field', null, { roleId: NOBODY, extra: true }],
      ['no role', null, {}],
    ])('%s → 400', async (_, userId, body) => {
      await as(ana)
        .patch(userId ? member(userId) : member(sam), body)
        .expect(400);
    });
  });

  describe('always at least one Owner', () => {
    it('an Owner may demote another Owner while one remains', async () => {
      await as(ana).patch(member(owen), { roleId: roleIds.Staff }).expect(200);
      expect(await countOwners()).toBe(1);
    });

    it('the last Owner cannot demote or remove themselves → 409', async () => {
      const res = await as(ana).patch(member(ana), { roleId: roleIds.Staff }).expect(409);
      expect((res.body as ProblemDetails).detail).toBe('A store needs at least one Owner.');
      await as(ana).delete(member(ana)).expect(409);
      expect(await roleOf(ana)).toBe('Owner');
    });

    it('making someone else Owner first, then stepping down, works', async () => {
      await as(ana).patch(member(owen), { roleId: roleIds.Owner }).expect(200);
      await as(owen).patch(member(ana), { roleId: roleIds.Staff }).expect(200);
      await as(owen).patch(member(ana), { roleId: roleIds.Owner }).expect(200);
      expect(await countOwners()).toBe(2);
    });

    it('two Owners demoting each other at the same moment: exactly one wins, one Owner is left', async () => {
      for (let round = 0; round < 5; round++) {
        await setRole(ana, 'Owner');
        await setRole(owen, 'Owner');
        const results = await Promise.all([
          as(ana).patch(member(owen), { roleId: roleIds.Staff }),
          as(owen).patch(member(ana), { roleId: roleIds.Staff }),
        ]);
        // The loser waits for the lock, then finds it is no Owner any more: 403 (it lost its
        // rights) or 409 (last Owner). Never two 200s, which would leave the store with no Owner.
        expect(results.filter((r) => r.status === 200)).toHaveLength(1);
        expect(results.map((r) => r.status).sort()[1]).toBeOneOf([403, 409]);
        expect(await countOwners()).toBe(1);
      }
      await setRole(ana, 'Owner');
      await setRole(owen, 'Owner');
    });

    it('two Owners removing each other at the same moment: exactly one wins', async () => {
      const results = await Promise.all([
        as(ana).delete(member(owen)),
        as(owen).delete(member(ana)),
      ]);
      // The loser may get 403 instead of 409: by the time it runs, its caller is removed.
      expect(results.filter((r) => r.status === 204)).toHaveLength(1);
      expect(await countOwners()).toBe(1);
      const removed = results[0]?.status === 204 ? owen : ana;
      await setRole(removed, 'Owner');
    });
  });

  describe('DELETE /stores/{storeId}/members/{userId}', () => {
    it('removes the member → 204; their next request is refused; one audit entry', async () => {
      await setRole(sam, 'Picker');
      await as(sam).get(`/stores/${acme}`).expect(200);
      await as(lea).delete(member(sam)).expect(204);
      await as(sam).get(`/stores/${acme}`).expect(403);
      expect(await roleOf(sam)).toBeUndefined();
      expect((await lastAudit('store.member.removed')).metadata).toMatchObject({
        userId: sam.userId,
        role: { name: 'Picker' },
      });
    });

    it('Lead cannot remove an Owner → 403; Staff cannot remove anyone → 403', async () => {
      await as(lea).delete(member(ana)).expect(403);
      await setRole(sam, 'Staff');
      await as(sam).delete(member(lea)).expect(403);
      expect(await roleOf(ana)).toBe('Owner');
    });

    it('an unknown member → 404', async () => {
      await as(ana).delete(member(NOBODY)).expect(404);
    });

    it('a role nobody holds any more can then be deleted', async () => {
      await as(ana).delete(member(lea)).expect(204);
      await as(ana).delete(`/stores/${acme}/roles/${roleIds.Lead}`).expect(204);
    });
  });
});

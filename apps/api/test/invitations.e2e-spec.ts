// Sending invitations (Step 9, piece 9.3; R3). Against the real Postgres, through the real app.
import { createHash } from 'node:crypto';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { ENV } from '../src/config/config.module.js';
import type { Env } from '../src/config/env.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Person {
  token: string;
  userId: string;
}

interface Invitation {
  id: string;
  email: string;
  role: { id: string; name: string };
  invitedBy: { userId: string; email: string | null };
  expiresAt: string;
  expired: boolean;
}

const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';
const DAY = 24 * 60 * 60 * 1000;

async function startApp(env?: Partial<Env>): Promise<INestApplication<App>> {
  let builder = Test.createTestingModule({ imports: [AppModule] });
  if (env) {
    const real = (await Test.createTestingModule({ imports: [AppModule] }).compile()).get<Env>(ENV);
    builder = builder.overrideProvider(ENV).useValue({ ...real, ...env });
  }
  const app = (await builder.compile()).createNestApplication<INestApplication<App>>();
  app.useLogger(false);
  setUpApp(app);
  await app.init();
  return app;
}

describe('store invitations', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let ana: Person; // Owner of acme
  let sam: Person; // Staff at acme
  let lea: Person; // "Lead" at acme: members:manage and orders only
  let bob: Person; // Owner of bolt, not in acme
  let acme: string;
  let bolt: string;
  const roleIds: Record<string, string> = {};
  // Every message the API logs, so a test can find the invite link (R3: it goes to the log).
  const logged: string[] = [];

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => {
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${person.token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      post: (path: string, body: object) => auth(http().post(path)).send(body),
      delete: (path: string) => auth(http().delete(path)),
    };
  };
  const invitations = (storeId: string) => `/stores/${storeId}/invitations`;
  const invite = (person: Person, email: string, role: string, storeId = acme) =>
    as(person).post(invitations(storeId), { email, roleId: roleIds[role] ?? role });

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

  /** The token from the newest logged link for `email`. */
  const linkTokenFor = (email: string) => {
    const line = logged.findLast((l) => l.startsWith(`Invitation link for ${email}: `));
    const match = line?.match(/\/invite\/([0-9a-f-]{36})\/([\w-]{43})$/);
    if (!match) throw new Error(`No invite link logged for ${email}`);
    return { storeId: match[1], token: match[2] };
  };

  const listOf = async (storeId = acme) =>
    (
      (
        await as(storeId === acme ? ana : bob)
          .get(invitations(storeId))
          .expect(200)
      ).body as {
        invitations: Invitation[];
      }
    ).invitations;

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    await resetTestDatabase();
    app = await startApp();
    prisma = app.get(PRISMA);

    const a = await merchant('ana');
    const b = await merchant('bob');
    [ana, bob, acme, bolt] = [a, b, a.storeId, b.storeId];
    [sam, lea] = await Promise.all([merchant('sam'), merchant('lea')]);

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
      await tx.membership.createMany({
        data: [
          { storeId: acme, userId: sam.userId, roleId: roleIds.Staff ?? '' },
          { storeId: acme, userId: lea.userId, roleId: roleIds.Lead ?? '' },
        ],
      });
    });
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await app.close();
    await resetTestDatabase();
  });

  describe('POST /stores/{storeId}/invitations', () => {
    it('the Owner invites an email with a role → 201, valid for 7 days, without the link', async () => {
      const before = Date.now();
      const res = await invite(ana, '  New.Person@Example.com ', 'Picker').expect(201);
      const body = res.body as Invitation;
      expect(body).toMatchObject({
        email: 'new.person@example.com',
        role: { id: roleIds.Picker, name: 'Picker' },
        invitedBy: { userId: ana.userId, email: 'ana@example.com' },
        expired: false,
      });
      const ttl = new Date(body.expiresAt).getTime() - before;
      expect(ttl).toBeGreaterThan(7 * DAY - 60_000);
      expect(ttl).toBeLessThanOrEqual(7 * DAY + 60_000);
      // The inviter never gets the secret: they could otherwise accept it as someone else.
      expect(JSON.stringify(res.body)).not.toMatch(/invite\/|token/i);
    });

    it('the link goes to the log; the database keeps only a hash of its secret', async () => {
      const { storeId, token } = linkTokenFor('new.person@example.com');
      expect(storeId).toBe(acme);
      const origin = app.get<Env>(ENV).WEB_ORIGINS[0];
      expect(logged).toContain(
        `Invitation link for new.person@example.com: ${origin}/invite/${acme}/${token}`,
      );
      const row = await inStore(acme, (tx) =>
        tx.storeInvitation.findFirstOrThrow({ where: { email: 'new.person@example.com' } }),
      );
      expect(row.tokenHash).toBe(createHash('sha256').update(token).digest('base64url'));
      expect(JSON.stringify(row)).not.toContain(token);
    });

    it('writes one audit entry', async () => {
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { storeId: acme, action: 'store.invitation.created' },
      });
      expect(entry.metadata).toMatchObject({ email: 'new.person@example.com', roleName: 'Picker' });
    });

    it('a second invite for the same email → 409; another store may invite that email', async () => {
      const res = await invite(ana, 'new.person@example.com', 'Staff').expect(409);
      expect((res.body as ProblemDetails).detail).toMatch(/already has a waiting invitation/);
      await invite(bob, 'new.person@example.com', roleIds.Staff ?? '', bolt).expect(404); // acme's role
      const boltStaff = await inStore(bolt, (tx) =>
        tx.role.findFirstOrThrow({ where: { name: 'Staff' } }),
      );
      await invite(bob, 'new.person@example.com', boltStaff.id, bolt).expect(201);
    });

    it('someone who is already a member → 409; someone with an account elsewhere → 201', async () => {
      const res = await invite(ana, 'sam@example.com', 'Picker').expect(409);
      expect((res.body as ProblemDetails).detail).toBe(
        'This person is already a member of the store.',
      );
      await invite(ana, 'bob@example.com', 'Picker').expect(201);
    });

    it('Lead may invite with a role at or below Lead, not above → 403, nothing saved', async () => {
      await invite(lea, 'picker@example.com', 'Picker').expect(201);
      await invite(lea, 'boss@example.com', 'Owner').expect(403);
      await invite(lea, 'boss@example.com', 'Staff').expect(403);
      expect((await listOf()).map((i) => i.email)).not.toContain('boss@example.com');
    });

    it('a refused invite writes no link to the log', async () => {
      const linesFor = (email: string) => logged.filter((l) => l.includes(email)).length;
      await invite(lea, 'refused@example.com', 'Owner').expect(403);
      await invite(ana, 'refused@example.com', NOBODY).expect(404);
      await invite(ana, 'sam@example.com', 'Picker').expect(409);
      expect(linesFor('refused@example.com')).toBe(0);
      expect(linesFor('sam@example.com')).toBe(0);
    });

    it('if the transaction fails at its very end, nothing is saved and no link is logged', async () => {
      const db = app.get(TenantDb);
      const real = db.run.bind(db);
      // The first run is the permission guard's; the second is the invite's own transaction. It
      // runs every step for real, then fails, so Postgres rolls it all back (like a failed commit).
      const spy = vi
        .spyOn(db, 'run')
        .mockImplementationOnce(real)
        .mockImplementationOnce((fn) =>
          real(async (tx) => {
            await fn(tx);
            throw new Error('commit failed');
          }),
        );
      try {
        await invite(ana, 'late@example.com', 'Picker').expect(500);
      } finally {
        spy.mockRestore();
      }
      expect(logged.filter((l) => l.includes('late@example.com'))).toEqual([]);
      expect((await listOf()).map((i) => i.email)).not.toContain('late@example.com');
      expect(
        await inStore(acme, (tx) =>
          tx.storeInvitation.count({ where: { email: 'late@example.com' } }),
        ),
      ).toBe(0);
    });

    it('Staff (no members:manage) → 403; another store → 403', async () => {
      await invite(sam, 'x@example.com', 'Picker').expect(403);
      await invite(bob, 'x@example.com', 'Picker').expect(403);
    });

    it.each([
      ['an unknown role', { email: 'x@example.com', roleId: NOBODY }, 404],
      ['an invalid email', { email: 'not-an-email', roleId: NOBODY }, 400],
      ['a role id that is not a UUID', { email: 'x@example.com', roleId: 'Owner' }, 400],
      ['an unknown field', { email: 'x@example.com', roleId: NOBODY, token: 'mine' }, 400],
    ])('%s → %i', async (_, body, status) => {
      await as(ana).post(invitations(acme), body).expect(status);
    });

    it('two invites for one email at the same moment: exactly one is saved', async () => {
      const results = await Promise.all([
        invite(ana, 'twice@example.com', 'Picker'),
        invite(lea, 'twice@example.com', 'Picker'),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
      expect((await listOf()).filter((i) => i.email === 'twice@example.com')).toHaveLength(1);
    });

    it('an expired invite is listed as expired, and inviting that email again replaces it', async () => {
      await invite(ana, 'late@example.com', 'Picker').expect(201);
      await inStore(acme, (tx) =>
        tx.storeInvitation.updateMany({
          where: { email: 'late@example.com' },
          data: { expiresAt: new Date(Date.now() - DAY) },
        }),
      );
      const old = (await listOf()).find((i) => i.email === 'late@example.com');
      expect(old?.expired).toBe(true);

      const again = (await invite(ana, 'late@example.com', 'Picker').expect(201))
        .body as Invitation;
      const now = (await listOf()).filter((i) => i.email === 'late@example.com');
      expect(now.map((i) => [i.id, i.expired])).toEqual([[again.id, false]]);
    });
  });

  describe('GET /stores/{storeId}/invitations', () => {
    it('lists waiting invites newest first; needs members:manage', async () => {
      const list = await listOf();
      expect(list[0]?.email).toBe('late@example.com');
      expect(list.map((i) => i.email)).toContain('new.person@example.com');
      await as(lea).get(invitations(acme)).expect(200);
      await as(sam).get(invitations(acme)).expect(403);
    });

    it("one store's invites are not in another store's list", async () => {
      expect((await listOf(bolt)).map((i) => i.email)).toEqual(['new.person@example.com']);
    });
  });

  describe('DELETE /stores/{storeId}/invitations/{invitationId}', () => {
    it('revokes → 204, gone, one audit entry; revoking again → 404', async () => {
      const target = (await listOf()).find((i) => i.email === 'picker@example.com');
      if (!target) throw new Error('missing invite');
      await as(lea)
        .delete(`${invitations(acme)}/${target.id}`)
        .expect(204);
      expect((await listOf()).map((i) => i.id)).not.toContain(target.id);
      await as(lea)
        .delete(`${invitations(acme)}/${target.id}`)
        .expect(404);
      const entry = await prisma.auditLog.findFirstOrThrow({
        where: { storeId: acme, action: 'store.invitation.revoked' },
      });
      expect(entry.metadata).toMatchObject({ invitationId: target.id });
    });

    it("Lead cannot revoke an invite to a role above Lead → 403; another store's invite → 404", async () => {
      const toOwner = (await invite(ana, 'co-owner@example.com', 'Owner').expect(201))
        .body as Invitation;
      await as(lea)
        .delete(`${invitations(acme)}/${toOwner.id}`)
        .expect(403);
      const boltInvite = (await listOf(bolt))[0];
      await as(ana)
        .delete(`${invitations(acme)}/${boltInvite?.id ?? NOBODY}`)
        .expect(404);
      await as(ana)
        .delete(`${invitations(acme)}/nope`)
        .expect(400);
    });

    it('a role with a waiting invite cannot be deleted; after revoking, it can', async () => {
      const temp = await inStore(acme, async (tx) => {
        const role = await tx.role.create({ data: { storeId: acme, name: 'Temp' } });
        await tx.rolePermission.create({
          data: { storeId: acme, roleId: role.id, permissionKey: 'orders:read' },
        });
        return role;
      });
      const inv = (await invite(ana, 'temp@example.com', temp.id).expect(201)).body as Invitation;
      await as(ana).delete(`/stores/${acme}/roles/${temp.id}`).expect(409);
      await as(ana)
        .delete(`${invitations(acme)}/${inv.id}`)
        .expect(204);
      await as(ana).delete(`/stores/${acme}/roles/${temp.id}`).expect(204);
    });
  });

  it('in production the link (a working secret) is never written to the log', async () => {
    const prod = await startApp({ NODE_ENV: 'production' });
    try {
      const res = await request(prod.getHttpServer())
        .post(invitations(acme))
        .set('Authorization', `Bearer ${ana.token}`)
        .send({ email: 'prod@example.com', roleId: roleIds.Picker })
        .expect(201);
      expect(res.status).toBe(201);
      const lines = logged.filter((l) => l.includes('prod@example.com'));
      expect(lines).toEqual([
        'Invitation created for prod@example.com; email delivery arrives in Phase 2.',
      ]);
      expect(lines.join()).not.toMatch(/\/invite\//);
    } finally {
      await prod.close();
    }
  });
});

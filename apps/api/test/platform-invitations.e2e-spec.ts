// Inviting platform staff (Step 13, piece 13.3; R16). Against the real Postgres, through the real app.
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
import { SuperAdminSeedService } from '../src/modules/identity/application/super-admin-seed.service.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { TenantDb } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

const PASSWORD = 'a long passphrase';
const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';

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

describe('admin: platform invitations (R16)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let admin: Person; // the seeded Super Admin
  let mona: Person; // "Staff manager": platform_members:manage only
  let sue: Person; // "Support": stores:read only
  let ana: Person & { storeId: string }; // a store Owner, not platform staff
  let superAdmin: string;
  let manager: string;
  let support: string;

  // Every message the API logs, so a test can find the invite link (it goes to the log).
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
  const invite = (who: Person, email: string, roleId: string) =>
    as(who).post('/admin/invitations', { email, roleId });
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;
  const linesFor = (email: string) => logged.filter((l) => l.includes(email));
  /** The token from the newest logged link for `email`. */
  const linkTokenFor = (email: string) => {
    const line = logged.findLast((l) => l.startsWith(`Platform invitation link for ${email}: `));
    const match = line?.match(/\/staff-invite\/([\w-]{43})$/);
    if (!match?.[1]) throw new Error(`No invite link logged for ${email}`);
    return match[1];
  };
  const listed = async () =>
    ((await as(admin).get('/admin/invitations').expect(200)).body as { invitations: Invitation[] })
      .invitations;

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

  async function role(name: string, permissions: string[]): Promise<string> {
    const created = await prisma.platformRole.create({ data: { name } });
    await prisma.platformRolePermission.createMany({
      data: permissions.map((permissionKey) => ({ roleId: created.id, permissionKey })),
    });
    return created.id;
  }

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
    await resetTestDatabase();
    app = await startApp();
    prisma = app.get(PRISMA);

    await app.get(SuperAdminSeedService).seed({ email: 'admin@example.com', password: PASSWORD });
    admin = await signIn('admin@example.com');
    superAdmin = (await prisma.platformRole.findFirstOrThrow({ where: { isSystem: true } })).id;
    manager = await role('Staff manager', ['platform_members:manage']);
    support = await role('Support', ['stores:read']);
    [mona, sue, ana] = await Promise.all([merchant('mona'), merchant('sue'), merchant('ana')]);
    await prisma.platformMember.createMany({
      data: [
        { userId: mona.userId, roleId: manager, invitedById: admin.userId },
        { userId: sue.userId, roleId: support, invitedById: admin.userId },
      ],
    });
  });
  afterEach(() => prisma.platformInvitation.deleteMany({}));
  afterAll(async () => {
    vi.restoreAllMocks();
    await resetTestDatabase();
    await app.close();
  });

  describe('POST /admin/invitations', () => {
    it('201 without the link; the link goes to the log; the database keeps only a hash', async () => {
      const before = Date.now();
      const res = await invite(admin, '  Lee@Example.com ', support).expect(201);
      const body = res.body as Invitation;
      expect(body).toStrictEqual({
        id: expect.any(String) as string,
        email: 'lee@example.com',
        role: { id: support, name: 'Support' },
        invitedBy: { userId: admin.userId, email: 'admin@example.com' },
        expiresAt: expect.any(String) as string,
        expired: false,
      });
      const days = (Date.parse(body.expiresAt) - before) / 86_400_000;
      expect(days).toBeGreaterThan(6.99);
      expect(days).toBeLessThan(7.01);

      const token = linkTokenFor('lee@example.com');
      expect(JSON.stringify(res.body)).not.toContain(token);
      const row = await prisma.platformInvitation.findUniqueOrThrow({ where: { id: body.id } });
      expect(row.tokenHash).toBe(createHash('sha256').update(token).digest('base64url'));
      expect(row.tokenHash).not.toContain(token);

      const audit = await prisma.auditLog.findMany({
        where: { action: 'platform.invitation.created' },
      });
      expect(audit).toHaveLength(1);
      expect(audit[0]).toMatchObject({
        actorUserId: admin.userId,
        storeId: null,
        metadata: { invitationId: body.id, email: 'lee@example.com', roleId: support },
      });
    });

    it('one waiting invite per email → 409; an expired one is replaced', async () => {
      await invite(admin, 'lee@example.com', support).expect(201);
      const again = await invite(admin, 'lee@example.com', manager).expect(409);
      expect(detail(again)).toBe(
        'This email already has a waiting invitation. Revoke it first to send a new one.',
      );
      await prisma.platformInvitation.updateMany({ data: { expiresAt: new Date(Date.now() - 1) } });
      expect((await listed())[0]?.expired).toBe(true);
      await invite(admin, 'lee@example.com', manager).expect(201);
      const list = await listed();
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({ role: { id: manager }, expired: false });
    });

    it('if the transaction fails at its very end, nothing is saved and no link is logged', async () => {
      const db = app.get(TenantDb);
      const real = db.runOnPlatform.bind(db);
      // Runs every step for real, then fails, so Postgres rolls it all back (like a failed commit).
      const spy = vi.spyOn(db, 'runOnPlatform').mockImplementationOnce((fn) =>
        real(async (tx) => {
          await fn(tx);
          throw new Error('commit failed');
        }),
      );
      try {
        await invite(admin, 'late@example.com', support).expect(500);
      } finally {
        spy.mockRestore();
      }
      expect(linesFor('late@example.com')).toEqual([]);
      expect(await prisma.platformInvitation.count()).toBe(0);
    });

    it('two invites for one email at once → one 201, one 409', async () => {
      const both = await Promise.all([
        invite(admin, 'twin@example.com', support),
        invite(admin, 'twin@example.com', support),
      ]);
      expect(both.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it('someone who is already platform staff → 409; a store Owner may be invited', async () => {
      const res = await invite(admin, 'sue@example.com', manager).expect(409);
      expect(detail(res)).toBe('This person is already platform staff.');
      await invite(admin, 'ana@example.com', support).expect(201);
    });

    it('a Staff manager may invite at their level, not as Super Admin or Support (403, nothing logged)', async () => {
      await invite(mona, 'max@example.com', manager).expect(201);
      const refused = await invite(mona, 'boss@example.com', superAdmin).expect(403);
      expect(detail(refused)).toBe('You cannot grant permissions you do not have yourself.');
      await invite(mona, 'helper@example.com', support).expect(403);
      expect([...linesFor('boss@example.com'), ...linesFor('helper@example.com')]).toEqual([]);
    });

    it('404 for an unknown role, and for a store role; 400 for bad bodies', async () => {
      expect(detail(await invite(admin, 'x@example.com', NOBODY).expect(404))).toBe(
        'Role not found.',
      );
      const roles = await as(ana).get(`/stores/${ana.storeId}/roles`).expect(200);
      const [owner] = (roles.body as { roles: { id: string }[] }).roles;
      await invite(admin, 'x@example.com', owner?.id ?? '').expect(404);
      await invite(admin, 'not an email', support).expect(400);
      await as(admin)
        .post('/admin/invitations', { email: 'x@example.com', roleId: support, note: 'hi' })
        .expect(400);
      expect(await prisma.platformInvitation.count()).toBe(0);
    });

    it('needs platform_members:manage: Support → 403, a store Owner → 403, no sign-in → 401', async () => {
      await invite(sue, 'x@example.com', support).expect(403);
      await invite(ana, 'x@example.com', support).expect(403);
      await http()
        .post('/admin/invitations')
        .send({ email: 'x@example.com', roleId: support })
        .expect(401);
    });
  });

  describe('GET /admin/invitations', () => {
    it('newest first, with who invited; a Staff manager may read, Support may not', async () => {
      await invite(admin, 'first@example.com', support).expect(201);
      await invite(mona, 'second@example.com', manager).expect(201);
      const res = await as(mona).get('/admin/invitations').expect(200);
      const list = (res.body as { invitations: Invitation[] }).invitations;
      expect(list.map((i) => [i.email, i.invitedBy.email])).toEqual([
        ['second@example.com', 'mona@example.com'],
        ['first@example.com', 'admin@example.com'],
      ]);
      await as(sue).get('/admin/invitations').expect(403);
    });
  });

  describe('DELETE /admin/invitations/{invitationId}', () => {
    it('revokes (204, one audit row); the second time → 404', async () => {
      const id = ((await invite(admin, 'lee@example.com', support).expect(201)).body as Invitation)
        .id;
      await as(admin).delete(`/admin/invitations/${id}`).expect(204);
      expect(await listed()).toEqual([]);
      expect(
        await prisma.auditLog.count({ where: { action: 'platform.invitation.revoked' } }),
      ).toBeGreaterThanOrEqual(1);
      expect(detail(await as(admin).delete(`/admin/invitations/${id}`).expect(404))).toBe(
        'Invitation not found.',
      );
    });

    it('a Staff manager cannot revoke an invite above their level → 403', async () => {
      const id = (
        (await invite(admin, 'boss@example.com', superAdmin).expect(201)).body as Invitation
      ).id;
      await as(mona).delete(`/admin/invitations/${id}`).expect(403);
      expect(await listed()).toHaveLength(1);
    });
  });

  it('in production the link (a working secret) is never written to the log', async () => {
    const prod = await startApp({ NODE_ENV: 'production' });
    try {
      await request(prod.getHttpServer())
        .post('/admin/invitations')
        .set('Authorization', `Bearer ${admin.token}`)
        .send({ email: 'prod@example.com', roleId: support })
        .expect(201);
      const lines = linesFor('prod@example.com');
      expect(lines).toEqual([
        'Platform invitation created for prod@example.com; email delivery arrives in Phase 2.',
      ]);
      expect(lines.join()).not.toMatch(/staff-invite/);
    } finally {
      await prod.close();
    }
  });
});

// Joining StoreGrid's staff from an invite link (Step 13, piece 13.4; R16). Real Postgres, real app.
import { type INestApplication, Logger } from '@nestjs/common';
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
const BAD_LINK = 'This invite link is not valid or has expired.';

interface Person {
  token: string;
  userId: string;
}

describe('staff invites: joining StoreGrid (R16)', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let admin: Person; // the seeded Super Admin
  let ana: Person & { storeId: string }; // a store Owner
  let support: string; // "Support": stores:read only
  let counter = 0;

  const logged: string[] = [];
  const http = () => request(app.getHttpServer());
  const as = (person: Person) => {
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${person.token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      post: (path: string, body: object = {}) => auth(http().post(path)).send(body),
    };
  };
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;
  const staffRow = (userId: string) => prisma.platformMember.findUnique({ where: { userId } });

  /** Invites `email` as Support and returns the link's token (it goes to the log). */
  async function inviteToken(email: string): Promise<string> {
    await as(admin).post('/admin/invitations', { email, roleId: support }).expect(201);
    const line = logged.findLast((l) => l.startsWith(`Platform invitation link for ${email}: `));
    const token = line?.match(/\/staff-invite\/([\w-]{43})$/)?.[1];
    if (!token) throw new Error(`No invite link logged for ${email}`);
    return token;
  }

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

  beforeAll(async () => {
    vi.spyOn(Logger.prototype, 'log').mockImplementation((message: unknown) => {
      logged.push(String(message));
    });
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
    const role = await prisma.platformRole.create({ data: { name: 'Support' } });
    await prisma.platformRolePermission.create({
      data: { roleId: role.id, permissionKey: 'stores:read' },
    });
    support = role.id;
  });
  afterAll(async () => {
    vi.restoreAllMocks();
    await resetTestDatabase();
    await app.close();
  });

  describe('GET /staff-invites/{token}', () => {
    it('shows the invite without signing in, and changes nothing', async () => {
      const token = await inviteToken('preview@example.com');
      const res = await http().get(`/staff-invites/${token}`).expect(200);
      expect(res.body).toStrictEqual({
        email: 'preview@example.com',
        role: { name: 'Support' },
        expiresAt: expect.any(String) as string,
        accountExists: false,
      });
      expect(
        await prisma.platformInvitation.count({ where: { email: 'preview@example.com' } }),
      ).toBe(1);
    });

    it('every bad link gets the same 404: unknown, wrong shape, expired, revoked', async () => {
      const unknown = 'A'.repeat(43);
      expect(detail(await http().get(`/staff-invites/${unknown}`).expect(404))).toBe(BAD_LINK);
      expect(detail(await http().get('/staff-invites/short').expect(404))).toBe(BAD_LINK);

      const expired = await inviteToken('old@example.com');
      await prisma.platformInvitation.updateMany({
        where: { email: 'old@example.com' },
        data: { expiresAt: new Date(Date.now() - 1) },
      });
      expect(detail(await http().get(`/staff-invites/${expired}`).expect(404))).toBe(BAD_LINK);

      const revoked = await inviteToken('gone@example.com');
      await prisma.platformInvitation.deleteMany({ where: { email: 'gone@example.com' } });
      expect(detail(await http().get(`/staff-invites/${revoked}`).expect(404))).toBe(BAD_LINK);
    });
  });

  describe('POST /staff-invites/{token}/accept (signed in)', () => {
    it('a store Owner accepts: staff with the invited role, invite used up, one audit row; still Owner', async () => {
      const token = await inviteToken('ana@example.com');
      const preview = await http().get(`/staff-invites/${token}`).expect(200);
      expect(preview.body).toMatchObject({ accountExists: true });

      const res = await as(ana).post(`/staff-invites/${token}/accept`).expect(200);
      expect(res.body).toStrictEqual({
        role: { id: support, name: 'Support', permissions: ['stores:read'] },
      });
      expect(await staffRow(ana.userId)).toMatchObject({
        roleId: support,
        invitedById: admin.userId,
      });
      expect(await prisma.platformInvitation.count({ where: { email: 'ana@example.com' } })).toBe(
        0,
      );
      expect(
        await prisma.auditLog.count({
          where: { action: 'platform.invitation.accepted', actorUserId: ana.userId },
        }),
      ).toBe(1);

      // Both sides, each from its own rows, with the same token (checked live).
      expect((await as(ana).get('/me').expect(200)).body).toMatchObject({ isPlatformStaff: true });
      await as(ana).get('/admin/stores').expect(200);
      await as(ana).get(`/stores/${ana.storeId}`).expect(200);
      await as(ana).get('/admin/staff').expect(403); // Support has no platform_members:manage

      // The link worked once.
      expect(detail(await as(ana).post(`/staff-invites/${token}/accept`).expect(404))).toBe(
        BAD_LINK,
      );
    });

    it('signed in with another email → 403, and the invite stays usable', async () => {
      const token = await inviteToken('lee@example.com');
      const bob = await merchant('bob');
      const res = await as(bob).post(`/staff-invites/${token}/accept`).expect(403);
      expect(detail(res)).toBe('This invite is for a different email address.');
      expect(await staffRow(bob.userId)).toBeNull();
      await http().get(`/staff-invites/${token}`).expect(200);
    });

    it('not signed in → 401', async () => {
      const token = await inviteToken('nosign@example.com');
      await http().post(`/staff-invites/${token}/accept`).expect(401);
    });

    it('someone who became staff meanwhile → 409, and nothing is used up', async () => {
      const cam = await merchant('cam');
      const token = await inviteToken('cam@example.com');
      await prisma.platformMember.create({ data: { userId: cam.userId, roleId: support } });
      const res = await as(cam).post(`/staff-invites/${token}/accept`).expect(409);
      expect(detail(res)).toBe('You are already platform staff.');
      await http().get(`/staff-invites/${token}`).expect(200);
    });

    it('race: two accepts at once → one 200, one 404, one staff row', async () => {
      const dan = await merchant('dan');
      const token = await inviteToken('dan@example.com');
      const answers = await Promise.all([
        as(dan).post(`/staff-invites/${token}/accept`),
        as(dan).post(`/staff-invites/${token}/accept`),
      ]);
      expect(answers.map((a) => a.status).sort()).toEqual([200, 404]);
      expect(await prisma.platformMember.count({ where: { userId: dan.userId } })).toBe(1);
    });
  });

  describe('POST /staff-invites/{token}/signup (new account)', () => {
    it('creates the account with the invited email, makes it staff, signs it in; no store is made', async () => {
      const email = `new${++counter}@example.com`;
      const token = await inviteToken(email);
      const res = await http()
        .post(`/staff-invites/${token}/signup`)
        .send({ password: PASSWORD })
        .expect(201);
      const body = res.body as {
        accessToken: string;
        user: { id: string; email: string };
        role: { id: string };
      };
      expect(body.user.email).toBe(email);
      expect(body.role.id).toBe(support);
      expect(res.headers['set-cookie']).toBeDefined();

      const lee = { token: body.accessToken, userId: body.user.id };
      await as(lee).get('/admin/stores').expect(200);
      expect((await as(lee).get('/me/stores').expect(200)).body).toMatchObject({ stores: [] });
      expect(await staffRow(lee.userId)).toMatchObject({ invitedById: admin.userId });
      await signIn(email); // the password works
      expect(
        detail(
          await http()
            .post(`/staff-invites/${token}/signup`)
            .send({ password: PASSWORD })
            .expect(404),
        ),
      ).toBe(BAD_LINK);
    });

    it('an existing account → 409 "sign in to accept"; nothing changes', async () => {
      const token = await inviteToken('bob@example.com');
      const res = await http()
        .post(`/staff-invites/${token}/signup`)
        .send({ password: PASSWORD })
        .expect(409);
      expect(detail(res)).toBe(
        'An account with this email already exists. Sign in to accept the invitation.',
      );
      await http().get(`/staff-invites/${token}`).expect(200);
    });

    it('a bad password or an email in the body → 400; a bad link → 404', async () => {
      const token = await inviteToken(`new${++counter}@example.com`);
      await http().post(`/staff-invites/${token}/signup`).send({ password: 'short' }).expect(400);
      await http()
        .post(`/staff-invites/${token}/signup`)
        .send({ password: PASSWORD, email: 'me@example.com' })
        .expect(400);
      await http()
        .post(`/staff-invites/${'A'.repeat(43)}/signup`)
        .send({ password: PASSWORD })
        .expect(404);
    });

    it('race: two sign-ups from one link at once → one account, one 201', async () => {
      const email = `new${++counter}@example.com`;
      const token = await inviteToken(email);
      const answers = await Promise.all([
        http().post(`/staff-invites/${token}/signup`).send({ password: PASSWORD }),
        http().post(`/staff-invites/${token}/signup`).send({ password: PASSWORD }),
      ]);
      expect(answers.map((a) => a.status).filter((s) => s === 201)).toHaveLength(1);
      expect(await prisma.user.count({ where: { email } })).toBe(1);
      const user = await prisma.user.findUniqueOrThrow({ where: { email } });
      expect(await staffRow(user.id)).not.toBeNull();
    });
  });
});

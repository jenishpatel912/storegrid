// The first Super Admin (Step 8, piece 8.3; requirement R15). Against the real Postgres.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { SuperAdminSeedService } from '../src/modules/identity/application/super-admin-seed.service.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { resetTestDatabase } from './helpers/database.js';

const PASSWORD = 'a long passphrase';

describe('seed the first Super Admin', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  const seed = (email: string, password = PASSWORD) =>
    app.get(SuperAdminSeedService).seed({ email, password });
  const superAdmins = () => prisma.platformMember.count({ where: { role: { isSystem: true } } });

  /** Signs in normally, then GETs `path` (default: /me) as that person. */
  async function signedInGet<T = { email: string; isPlatformStaff: boolean }>(
    email: string,
    path = '/me',
  ) {
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password: PASSWORD })
      .expect(200);
    const res = await request(app.getHttpServer())
      .get(path)
      .set('Authorization', `Bearer ${(login.body as { accessToken: string }).accessToken}`)
      .expect(200);
    return res.body as T;
  }
  const me = (email: string) => signedInGet(email);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);
  });
  beforeEach(() => resetTestDatabase());
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  it('a new email: creates the account and makes it Super Admin, who can sign in', async () => {
    expect(await seed('admin@example.com')).toMatchObject({ outcome: 'created' });
    expect(await me('admin@example.com')).toMatchObject({ isPlatformStaff: true });
  });

  it('refuses when a Super Admin exists, and creates no account', async () => {
    await seed('admin@example.com');
    expect(await seed('second@example.com')).toEqual({ outcome: 'already-exists' });
    expect(await superAdmins()).toBe(1);
    expect(await prisma.user.count({ where: { email: 'second@example.com' } })).toBe(0);
  });

  it('refuses even for the same person run twice: the command is not a way to reset anything', async () => {
    await seed('admin@example.com');
    expect(await seed('admin@example.com', 'a different passphrase')).toEqual({
      outcome: 'already-exists',
    });
    await me('admin@example.com'); // the old password still works
  });

  describe('an email that already has an account (a merchant)', () => {
    beforeEach(async () => {
      await request(app.getHttpServer())
        .post('/auth/signup')
        .send({
          email: 'ana@example.com',
          password: PASSWORD,
          storeName: 'Acme',
          storeSlug: 'acme',
          currency: 'USD',
        })
        .expect(201);
    });

    it('with its password: that account becomes Super Admin, and keeps its store', async () => {
      expect(await seed('ana@example.com')).toMatchObject({ outcome: 'promoted' });
      expect(await me('ana@example.com')).toMatchObject({ isPlatformStaff: true });
      // Still the Owner of Acme, nothing else. (Through the API: memberships are under RLS.)
      const { stores } = await signedInGet<{ stores: { slug: string; role: { name: string } }[] }>(
        'ana@example.com',
        '/me/stores',
      );
      expect(stores.map((s) => [s.slug, s.role.name])).toEqual([['acme', 'Owner']]);
      expect(await prisma.user.count()).toBe(1); // no second account
    });

    it('with the wrong password: refused, nothing changes', async () => {
      expect(await seed('ana@example.com', 'not her passphrase')).toEqual({
        outcome: 'wrong-password',
      });
      expect(await superAdmins()).toBe(0);
    });
  });

  it('two commands at the same moment: exactly one Super Admin, and no extra account', async () => {
    // Both pass the early check (no Super Admin yet); the lock makes the second wait and then
    // see the first one's Super Admin.
    const results = await Promise.all([seed('one@example.com'), seed('two@example.com')]);
    expect(results.map((r) => r.outcome).sort()).toEqual(['already-exists', 'created']);
    expect(await superAdmins()).toBe(1);
    expect(await prisma.user.count()).toBe(1);
  });
});

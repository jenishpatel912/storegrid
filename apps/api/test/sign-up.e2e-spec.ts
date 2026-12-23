// R1: sign-up creates a user, a store, its Owner and Staff roles and the owner's membership,
// all in one transaction (Step 7, piece 7.2). Against the real Postgres, as app_user.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { StoreAccessSetupService } from '../src/modules/access/application/store-access-setup.service.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface SignUpResponse {
  accessToken: string;
  user: { id: string; email: string };
  store: { id: string; slug: string; name: string; currency: string };
}

const valid = {
  email: 'ana@example.com',
  password: 'a long passphrase',
  storeName: 'Acme Mugs',
  storeSlug: 'acme',
  currency: 'USD',
};

async function startApp() {
  const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = moduleRef.createNestApplication<INestApplication<App>>();
  app.useLogger(false);
  setUpApp(app);
  await app.init();
  return app;
}

describe('POST /auth/signup', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;

  const signUp = (body: object) => request(app.getHttpServer()).post('/auth/signup').send(body);
  const problemOf = (res: request.Response) => res.body as ProblemDetails;

  /** Reads a store's roles and memberships the way the app does: through TenantDb, in that store. */
  const storeAccess = (storeId: string) =>
    app.get(StoreContext).run({ storeId }, () =>
      app.get(TenantDb).run(async (tx) => ({
        roles: await tx.role.findMany({
          orderBy: { name: 'asc' },
          select: {
            name: true,
            isSystem: true,
            permissions: { select: { permissionKey: true }, orderBy: { permissionKey: 'asc' } },
          },
        }),
        memberships: await tx.membership.findMany({ select: { userId: true, role: true } }),
      })),
    );

  beforeAll(async () => {
    app = await startApp();
    prisma = app.get(PRISMA);
  });
  beforeEach(async () => {
    await resetTestDatabase();
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  it('creates the user, the store, its two roles and the owner membership', async () => {
    const res = await signUp(valid).expect(201);
    const body = res.body as SignUpResponse;

    expect(body).toEqual({
      accessToken: expect.stringMatching(/^ey/) as unknown,
      tokenType: 'Bearer',
      expiresIn: 900,
      user: { id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown, email: 'ana@example.com' },
      store: {
        id: expect.stringMatching(/^[0-9a-f-]{36}$/) as unknown,
        slug: 'acme',
        name: 'Acme Mugs',
        currency: 'USD',
      },
    });

    const { roles, memberships } = await storeAccess(body.store.id);
    expect(
      roles.map((r) => [r.name, r.isSystem, r.permissions.map((p) => p.permissionKey)]),
    ).toEqual([
      [
        'Owner',
        true,
        [
          'members:manage',
          'orders:read',
          'orders:write',
          'products:read',
          'products:write',
          'roles:manage',
          'store:settings',
        ],
      ],
      ['Staff', false, ['orders:read', 'orders:write', 'products:read', 'products:write']],
    ]);
    expect(memberships).toHaveLength(1);
    expect(memberships[0]).toMatchObject({ userId: body.user.id, role: { name: 'Owner' } });
  });

  it('signs the new owner in: a refresh cookie and one session', async () => {
    const res = await signUp(valid).expect(201);
    expect(res.get('Set-Cookie')?.[0]).toMatch(/^__Secure-sg-refresh=/);
    expect(await prisma.session.count()).toBe(1);
  });

  it('stores an Argon2id hash, never the password, and never sends the hash back', async () => {
    const res = await signUp(valid).expect(201);
    const user = await prisma.user.findUniqueOrThrow({ where: { email: 'ana@example.com' } });

    expect(user.passwordHash).toMatch(/^\$argon2id\$/);
    expect(user.passwordHash).not.toContain(valid.password);
    expect(res.text).not.toContain('argon2');
  });

  it('cleans up input: email lowercased and trimmed, slug lowercased, currency uppercased', async () => {
    const res = await signUp({
      ...valid,
      email: '  Ana@Example.COM ',
      storeSlug: 'Acme',
      currency: 'usd',
    }).expect(201);
    const body = res.body as SignUpResponse;
    expect(body.user.email).toBe('ana@example.com');
    expect(body.store).toMatchObject({ slug: 'acme', currency: 'USD' });
  });

  describe('already in use', () => {
    beforeEach(async () => {
      await signUp(valid).expect(201);
    });

    it('same email → 409 naming the email field', async () => {
      const res = await signUp({ ...valid, storeSlug: 'other' }).expect(409);
      expect(problemOf(res).errors?.map((e) => e.field)).toEqual(['email']);
    });

    it('same email in other letter case → 409 too', async () => {
      await signUp({ ...valid, email: 'ANA@example.com', storeSlug: 'other' }).expect(409);
    });

    it('same store address → 409 naming the storeSlug field', async () => {
      const res = await signUp({ ...valid, email: 'bob@example.com' }).expect(409);
      expect(problemOf(res).errors?.map((e) => e.field)).toEqual(['storeSlug']);
    });

    it('both → 409 naming both fields at once', async () => {
      const res = await signUp(valid).expect(409);
      expect(problemOf(res).errors?.map((e) => e.field)).toEqual(['email', 'storeSlug']);
    });

    it('nothing extra was created by the refused sign-ups', async () => {
      await signUp({ ...valid, storeSlug: 'other' }).expect(409);
      await signUp({ ...valid, email: 'bob@example.com' }).expect(409);
      expect(await prisma.user.count()).toBe(1);
      expect(await prisma.store.count()).toBe(1);
    });
  });

  it('two sign-ups with the same email at the same moment: one wins, one gets 409', async () => {
    // Both may pass the friendly "is it free?" check; the unique index decides.
    const results = await Promise.all([
      signUp({ ...valid, storeSlug: 'first' }),
      signUp({ ...valid, storeSlug: 'second' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.user.count()).toBe(1);
    expect(await prisma.store.count()).toBe(1);
  });

  it('two sign-ups with the same store address at the same moment: one wins, one gets 409', async () => {
    const results = await Promise.all([
      signUp(valid),
      signUp({ ...valid, email: 'bob@example.com' }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    expect(await prisma.store.count()).toBe(1);
    expect(await prisma.user.count()).toBe(1);
  });

  it.each([
    ['a reserved store address', { storeSlug: 'admin' }, 'storeSlug'],
    ['a store address with a dot', { storeSlug: 'acme.shop' }, 'storeSlug'],
    ['a store address that is too short', { storeSlug: 'ab' }, 'storeSlug'],
    ['a password under 12 characters', { password: 'short pass' }, 'password'],
    ['an invalid email', { email: 'ana@' }, 'email'],
    ['an unknown currency', { currency: 'XYZ' }, 'currency'],
    ['an empty store name', { storeName: '   ' }, 'storeName'],
  ])('%s → 400 naming the field', async (_, change, field) => {
    const res = await signUp({ ...valid, ...change }).expect(400);
    expect(problemOf(res).errors?.map((e) => e.field)).toEqual([field]);
    expect(await prisma.user.count()).toBe(0);
  });

  it('an unknown field → 400 (no silent typos)', async () => {
    const { password, ...rest } = valid;
    await signUp({ ...rest, pasword: password }).expect(400);
  });
});

describe('POST /auth/signup when a step fails half-way', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    await resetTestDatabase();
    // The user and the store are already inserted when creating the roles fails.
    app = await startApp();
    const access = app.get(StoreAccessSetupService);
    access.setUpNewStore = () => Promise.reject(new Error('simulated failure'));
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  it('answers 500 and leaves nothing behind: no user, no store', async () => {
    await request(app.getHttpServer()).post('/auth/signup').send(valid).expect(500);
    const prisma = app.get<PrismaClient>(PRISMA);
    expect(await prisma.user.count()).toBe(0);
    expect(await prisma.store.count()).toBe(0);
  });
});

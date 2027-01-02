// Locked by default (Step 7, piece 7.4; Step 5 plan, section 4): every route needs a valid
// access token unless it is marked @Public(). Against the real Postgres, through the real app.
import { type INestApplication, RequestMethod } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { DiscoveryModule, DiscoveryService, MetadataScanner, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import { generateKeyPairSync } from 'node:crypto';
import { importJWK, SignJWT } from 'jose';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import { IS_PUBLIC } from '../src/common/public.decorator.js';
import { SIGNED_IN } from '../src/common/signed-in.decorator.js';
import { PLATFORM_ACCESS } from '../src/modules/access/api/platform-access.rule.js';
import { STORE_ACCESS } from '../src/modules/access/api/store-access.rule.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { resetTestDatabase } from './helpers/database.js';

/**
 * The routes anyone may call without signing in. A new public route must be added here too:
 * opening a door is a deliberate change that a reviewer sees.
 */
const PUBLIC_ROUTES = [
  // The shopper's cart (Step 11): the cart id is the key, as for the GET and POSTs below.
  'DELETE /storefront/:storeSlug/carts/:cartId/items/:variantId',
  'GET /health/live',
  'GET /health/ready',
  // The invite link's secret is the proof (Step 9, piece 9.4), here and in its sign-up below.
  'GET /invites/:storeId/:token',
  // A staff invite link's secret is the proof (Step 13, piece 13.4), here and in its sign-up below.
  'GET /staff-invites/:token',
  // The storefront (Step 11): shoppers browse without an account; only active products show.
  'GET /storefront/:storeSlug',
  // The cart id is the shopper's key (a random UUIDv4), here and in the two POSTs below.
  'GET /storefront/:storeSlug/carts/:cartId',
  'GET /storefront/:storeSlug/products',
  'GET /storefront/:storeSlug/products/:productSlug',
  'PATCH /storefront/:storeSlug/carts/:cartId/items/:variantId',
  'POST /auth/login',
  'POST /auth/logout',
  'POST /auth/logout-all',
  'POST /auth/refresh',
  'POST /auth/signup',
  'POST /invites/:storeId/:token/signup',
  'POST /staff-invites/:token/signup',
  'POST /storefront/:storeSlug/carts',
  // "Pay" (Step 12): the cart id is the key, as for the cart routes; the order is a copy of it.
  'POST /storefront/:storeSlug/carts/:cartId/checkout',
  'POST /storefront/:storeSlug/carts/:cartId/items',
];

/** The labels that say who may call a locked route. Each locked route needs exactly one. */
const ACCESS_RULES = {
  signedIn: SIGNED_IN,
  store: STORE_ACCESS,
  platform: PLATFORM_ACCESS,
} as const;

interface Route {
  method: string;
  path: string;
  isPublic: boolean;
  rules: (keyof typeof ACCESS_RULES)[];
}

/** Every route of the app, read from Nest's own metadata (what @Controller/@Get/@Post wrote). */
function allRoutes(app: INestApplication): Route[] {
  const discovery = app.get(DiscoveryService);
  const scanner = app.get(MetadataScanner);
  const reflector = app.get(Reflector);
  const routes: Route[] = [];

  for (const wrapper of discovery.getControllers()) {
    const controller = wrapper.metatype as (new (...args: never[]) => object) | null;
    if (!controller) continue;
    const base = String(Reflect.getMetadata(PATH_METADATA, controller) ?? '');
    const prototype = controller.prototype as Record<string, (...args: unknown[]) => unknown>;

    for (const name of scanner.getAllMethodNames(prototype)) {
      const handler = prototype[name];
      const path = Reflect.getMetadata(PATH_METADATA, handler) as string | undefined;
      if (path === undefined) continue; // a helper method, not a route
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as number];
      const full = `/${[base, path].filter((p) => p && p !== '/').join('/')}`.replace(/\/+/g, '/');
      const isPublic = reflector.getAllAndOverride<boolean>(IS_PUBLIC, [handler, controller]);
      const rules = (Object.keys(ACCESS_RULES) as (keyof typeof ACCESS_RULES)[]).filter(
        (rule) =>
          reflector.getAllAndOverride(ACCESS_RULES[rule], [handler, controller]) !== undefined,
      );
      routes.push({ method, path: full, isPublic: isPublic === true, rules });
    }
  }
  return routes.sort((a, b) => `${a.method} ${a.path}`.localeCompare(`${b.method} ${b.path}`));
}

describe('locked by default', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let accessToken: string;
  let userId: string;

  const http = () => request(app.getHttpServer());
  const me = (token?: string) => {
    const req = http().get('/me');
    return token === undefined ? req : req.set('Authorization', `Bearer ${token}`);
  };

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule, DiscoveryModule],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);

    const res = await http()
      .post('/auth/signup')
      .send({
        email: 'ana@example.com',
        password: 'a long passphrase',
        storeName: 'Acme',
        storeSlug: 'acme',
        currency: 'USD',
      })
      .expect(201);
    ({ accessToken } = res.body as { accessToken: string });
    userId = (res.body as { user: { id: string } }).user.id;
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('every route', () => {
    it('the public routes are exactly the expected list', () => {
      const open = allRoutes(app)
        .filter((r) => r.isPublic)
        .map((r) => `${r.method} ${r.path}`);
      expect(open).toEqual(PUBLIC_ROUTES);
    });

    it('every locked route says who may call it: exactly one access rule', () => {
      const locked = allRoutes(app).filter((r) => !r.isPublic);
      for (const route of locked) {
        // A new route without a rule fails here: its author must decide who may call it.
        expect({ route: `${route.method} ${route.path}`, rules: route.rules.length }).toEqual({
          route: `${route.method} ${route.path}`,
          rules: 1,
        });
        // A store rule needs the store in the URL; the guard reads it from there.
        if (route.rules[0] === 'store') expect(route.path).toMatch(/^\/stores\/:storeId(\/|$)/);
        // Platform staff routes live under /admin, and only there: easy to spot, easy to rate-limit.
        if (route.rules[0] === 'platform') expect(route.path).toMatch(/^\/admin(\/|$)/);
        else expect(route.path).not.toMatch(/^\/admin(\/|$)/);
      }
    });

    it('every other route answers 401 without a token, and with a forged one', async () => {
      const locked = allRoutes(app).filter((r) => !r.isPublic);
      expect(locked.length).toBeGreaterThan(0); // the test must not pass by finding nothing

      for (const route of locked) {
        // Any :param gets a well-formed value, so the request reaches the guard, not a 404.
        const url = route.path.replace(/:\w+/g, '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58');
        const call = () =>
          http()[route.method.toLowerCase() as 'get' | 'post' | 'put' | 'patch' | 'delete'](url);

        const anonymous = await call();
        // The header proves the AuthGuard refused it, not a check inside the route itself.
        expect({
          route: `${route.method} ${route.path}`,
          status: anonymous.status,
          refusedBy: anonymous.get('WWW-Authenticate'),
        }).toEqual({ route: `${route.method} ${route.path}`, status: 401, refusedBy: 'Bearer' });
        const forged = await call().set('Authorization', 'Bearer eyJhbGciOiJub25lIn0.e30.');
        expect(forged.status).toBe(401);
      }
    });
  });

  describe('GET /me', () => {
    it('with a valid token → 200 and my profile', async () => {
      const res = await me(accessToken).expect(200);
      expect(res.body).toEqual({
        id: userId,
        email: 'ana@example.com',
        createdAt: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T/) as unknown,
        isPlatformStaff: false,
      });
    });

    it('platform staff are told so', async () => {
      const superAdmin = await prisma.platformRole.findFirstOrThrow({ where: { isSystem: true } });
      await prisma.platformMember.create({ data: { userId, roleId: superAdmin.id } });
      try {
        const res = await me(accessToken).expect(200);
        expect(res.body).toMatchObject({ isPlatformStaff: true });
      } finally {
        await prisma.platformMember.delete({ where: { userId } });
      }
    });

    it('without a token → 401, and the client is told a Bearer token is expected', async () => {
      const res = await me().expect(401);
      expect(res.get('WWW-Authenticate')).toBe('Bearer');
      expect(res.body).toMatchObject({ detail: 'Please sign in.' });
    });

    it('with a bad token → 401 invalid_token (so the web app knows to refresh)', async () => {
      const res = await me('not-a-token').expect(401);
      expect(res.get('WWW-Authenticate')).toBe('Bearer error="invalid_token"');
    });

    it('a token signed with another key is refused', async () => {
      const otherKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'jwk' });
      const forged = await new SignJWT({ sid: 'x' })
        .setProtectedHeader({ alg: 'EdDSA', typ: 'at+jwt', kid: 'dev-only-2026-12' })
        .setSubject(userId)
        .setIssuer('storegrid-api')
        .setAudience('storegrid-api')
        .setIssuedAt()
        .setExpirationTime('15m')
        .sign(await importJWK({ ...otherKey, alg: 'EdDSA' }));
      await me(forged).expect(401);
    });

    it('the scheme must be Bearer; the token itself is not enough', async () => {
      await http().get('/me').set('Authorization', accessToken).expect(401);
      await http().get('/me').set('Authorization', `Basic ${accessToken}`).expect(401);
      await http().get('/me').set('authorization', `bearer ${accessToken}`).expect(200);
    });

    it('known trade-off: after sign-out the access token works until it expires (≤ 15 min)', async () => {
      // Checking tokens without the database is what makes them fast; the price is this window.
      // Store access is checked live from Step 8, so a removed staff member still loses it at once.
      const login = await http()
        .post('/auth/login')
        .send({ email: 'ana@example.com', password: 'a long passphrase' })
        .expect(200);
      const token = (login.body as { accessToken: string }).accessToken;
      const cookie = login.get('Set-Cookie')!.find((c) => c.startsWith('__Secure-sg-refresh='))!;
      await http().post('/auth/logout').set('Cookie', cookie.split(';')[0]).expect(204);
      await me(token).expect(200);
    });
  });
});

// Staying signed in and signing out (Step 7, piece 7.3b; Step 5 plan, section 2).
// Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { hashRefreshSecret } from '../src/modules/identity/domain/refresh-token.js';
import { AccessTokens } from '../src/modules/identity/infrastructure/access-tokens.js';
import { SessionsRepository } from '../src/modules/identity/infrastructure/sessions.repository.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { resetTestDatabase } from './helpers/database.js';

const COOKIE = '__Secure-sg-refresh';
const ana = { email: 'ana@example.com', password: 'a long passphrase' };

interface TokenResponse {
  accessToken: string;
  expiresIn: number;
}

describe('refresh and sign-out', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;

  const http = () => request(app.getHttpServer());
  /** The refresh token a response set, or undefined if it set none. */
  const tokenSetBy = (res: request.Response) => {
    const cookie = res.get('Set-Cookie')?.find((c) => c.startsWith(`${COOKIE}=`));
    return cookie?.split(';')[0].slice(COOKIE.length + 1);
  };
  const clearsCookie = (res: request.Response) =>
    res
      .get('Set-Cookie')
      ?.some((c) => c.startsWith(`${COOKIE}=;`) && /Expires=Thu, 01 Jan 1970/.test(c));
  const post = (path: string, token?: string) => {
    const req = http().post(path);
    return token === undefined ? req : req.set('Cookie', `${COOKIE}=${token}`);
  };
  const refresh = (token?: string) => post('/auth/refresh', token);
  const sessionIdOf = (token: string) => token.split('.')[0];
  /** Signs Ana in on a new "device" and returns its refresh token. */
  const signIn = async () => tokenSetBy(await http().post('/auth/login').send(ana).expect(200))!;
  /** Moves the session's last rotation into the past, as if time had passed. */
  const rotatedSecondsAgo = (token: string, seconds: number) =>
    prisma.session.update({
      where: { id: sessionIdOf(token) },
      data: { rotatedAt: new Date(Date.now() - seconds * 1000) },
    });

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);
    await http()
      .post('/auth/signup')
      .send({ ...ana, storeName: 'Acme', storeSlug: 'acme', currency: 'USD' })
      .expect(201);
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('POST /auth/refresh', () => {
    it('rotates: a new access token and a new refresh token for the same session', async () => {
      const first = await signIn();
      const res = await refresh(first).expect(200);
      const second = tokenSetBy(res)!;

      expect(second).toBeDefined();
      expect(second).not.toBe(first);
      expect(sessionIdOf(second)).toBe(sessionIdOf(first));
      const claims = await app.get(AccessTokens).verify((res.body as TokenResponse).accessToken);
      expect(claims?.sessionId).toBe(sessionIdOf(first));
      await refresh(second).expect(200); // the new one works
    });

    it('only one of two rotations with the same token can win (the UPDATE checks the current token)', async () => {
      // Two requests that both read the session before either writes: the race the HTTP test
      // below cannot force. Both try to replace the same current token; the database decides.
      const token = await signIn();
      const current = hashRefreshSecret(token.split('.')[1]);
      const sessions = app.get(SessionsRepository);
      const results = await Promise.all([
        sessions.rotate(sessionIdOf(token), current, hashRefreshSecret('tab-a')),
        sessions.rotate(sessionIdOf(token), current, hashRefreshSecret('tab-b')),
      ]);
      expect(results.sort()).toEqual([false, true]);
    });

    it('two tabs at once with the same token: both get an access token', async () => {
      const token = await signIn();
      const [a, b] = await Promise.all([refresh(token), refresh(token)]);
      expect([a.status, b.status]).toEqual([200, 200]);
      // Exactly one rotated (set a new cookie); the other was inside the grace period.
      expect([tokenSetBy(a), tokenSetBy(b)].filter(Boolean)).toHaveLength(1);
    });

    it('the old token within 30 seconds → an access token only, no new cookie', async () => {
      const old = await signIn();
      await refresh(old).expect(200);
      const res = await refresh(old).expect(200);
      expect((res.body as TokenResponse).accessToken).toMatch(/^ey/);
      expect(tokenSetBy(res)).toBeUndefined();
    });

    it('the old token after 30 seconds → theft: 401, and the whole session ends', async () => {
      const stolen = await signIn();
      const current = tokenSetBy(await refresh(stolen).expect(200))!;
      await rotatedSecondsAgo(current, 31);

      const res = await refresh(stolen).expect(401);
      expect(clearsCookie(res)).toBe(true);
      // The real owner's newer token is cancelled too: we cannot tell which holder is the thief.
      await refresh(current).expect(401);
      const session = await prisma.session.findUniqueOrThrow({
        where: { id: sessionIdOf(current) },
      });
      expect(session.revokedAt).not.toBeNull();
    });

    it('a session unused for over 7 days → 401', async () => {
      const token = await signIn();
      await prisma.session.update({
        where: { id: sessionIdOf(token) },
        data: { lastUsedAt: new Date(Date.now() - 8 * 24 * 3600 * 1000) },
      });
      await refresh(token).expect(401);
    });

    it('a session past its 30-day limit → 401', async () => {
      const token = await signIn();
      await prisma.session.update({
        where: { id: sessionIdOf(token) },
        data: { expiresAt: new Date(Date.now() - 1000) },
      });
      await refresh(token).expect(401);
    });

    it.each([
      ['no cookie', undefined],
      ['garbage', 'garbage'],
      ['an unknown session', `01a2a2fc-7b90-7ef4-b288-e8afef5f1f58.${'x'.repeat(43)}`],
    ])('%s → 401 with the same message', async (_, token) => {
      const res = await refresh(token).expect(401);
      expect(res.body).toMatchObject({ detail: 'Your session has ended. Please sign in again.' });
    });

    it('a guessed secret for a real session → 401, but the owner stays signed in', async () => {
      // The session id is in every access token: knowing it must not let anyone sign the owner out.
      const token = await signIn();
      await refresh(`${sessionIdOf(token)}.${'x'.repeat(43)}`).expect(401);
      await refresh(token).expect(200);
    });
  });

  describe('CSRF: the Origin check', () => {
    it('from our web app → allowed', async () => {
      await refresh(await signIn())
        .set('Origin', 'http://localhost:5173')
        .expect(200);
    });

    it('from another site → 403, and the token is untouched', async () => {
      const token = await signIn();
      await refresh(token).set('Origin', 'https://free-coupons.example').expect(403);
      await post('/auth/logout', token).set('Origin', 'https://free-coupons.example').expect(403);
      await refresh(token).expect(200); // still valid: the forged requests did nothing
    });

    it('no Origin (not a browser, e.g. curl or a mobile app) → allowed', async () => {
      await refresh(await signIn()).expect(200);
    });
  });

  describe('POST /auth/logout', () => {
    it('ends this session, clears the cookie, and the token stops working', async () => {
      const token = await signIn();
      const res = await post('/auth/logout', token).expect(204);
      expect(clearsCookie(res)).toBe(true);
      await refresh(token).expect(401);
    });

    it('other devices stay signed in', async () => {
      const phone = await signIn();
      const laptop = await signIn();
      await post('/auth/logout', phone).expect(204);
      await refresh(laptop).expect(200);
    });

    it('without a cookie, or twice → still 204 (the result is the same: signed out)', async () => {
      await post('/auth/logout').expect(204);
      const token = await signIn();
      await post('/auth/logout', token).expect(204);
      await post('/auth/logout', token).expect(204);
    });

    it('only the token holder can end a session, not someone who knows its id', async () => {
      const token = await signIn();
      await post('/auth/logout', `${sessionIdOf(token)}.${'x'.repeat(43)}`).expect(204);
      await refresh(token).expect(200);
    });
  });

  describe('POST /auth/logout-all', () => {
    it("ends every one of the user's sessions", async () => {
      const phone = await signIn();
      const laptop = await signIn();
      await post('/auth/logout-all', laptop).expect(204);
      await refresh(phone).expect(401);
      await refresh(laptop).expect(401);
      expect(await prisma.session.count({ where: { revokedAt: null } })).toBe(0);
    });

    it('needs a valid refresh token → otherwise 401, and nothing ends', async () => {
      const token = await signIn();
      await post('/auth/logout-all').expect(401);
      await post('/auth/logout-all', 'garbage').expect(401);
      await refresh(token).expect(200);
    });
  });
});

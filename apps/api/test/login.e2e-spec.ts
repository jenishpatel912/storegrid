// R2: sign in (Step 7, piece 7.3a). Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { hashRefreshSecret } from '../src/modules/identity/domain/refresh-token.js';
import { AccessTokens } from '../src/modules/identity/infrastructure/access-tokens.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { resetTestDatabase } from './helpers/database.js';

interface LoginResponse {
  accessToken: string;
  tokenType: string;
  expiresIn: number;
  user: { id: string; email: string };
}

const ana = {
  email: 'ana@example.com',
  password: 'a long passphrase',
  storeName: 'Acme',
  storeSlug: 'acme',
  currency: 'USD',
};

describe('POST /auth/login', () => {
  let app: INestApplication<App>;
  let prisma: PrismaClient;
  let anaId: string;

  const login = (body: object) =>
    request(app.getHttpServer()).post('/auth/login').set('User-Agent', 'test-browser').send(body);
  const refreshCookieOf = (res: request.Response) =>
    res.get('Set-Cookie')?.find((c) => c.startsWith('__Secure-sg-refresh='));

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    prisma = app.get(PRISMA);
    const res = await request(app.getHttpServer()).post('/auth/signup').send(ana).expect(201);
    anaId = (res.body as LoginResponse).user.id;
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  it('the right password → 200, an access token for this user, and a refresh cookie', async () => {
    const res = await login({ email: ana.email, password: ana.password }).expect(200);
    const body = res.body as LoginResponse;

    expect(body).toMatchObject({ tokenType: 'Bearer', expiresIn: 900, user: { id: anaId } });
    const claims = await app.get(AccessTokens).verify(body.accessToken);
    expect(claims?.userId).toBe(anaId);

    // The session in the token exists and belongs to Ana.
    const session = await prisma.session.findUniqueOrThrow({ where: { id: claims!.sessionId } });
    expect(session).toMatchObject({ userId: anaId, userAgent: 'test-browser', revokedAt: null });
  });

  it('the refresh cookie is httpOnly, Secure, SameSite=Strict and only sent to /auth', async () => {
    const cookie = refreshCookieOf(await login({ email: ana.email, password: ana.password }));
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; Secure/);
    expect(cookie).toMatch(/; SameSite=Strict/);
    expect(cookie).toMatch(/; Path=\/auth;/);
    expect(cookie).toMatch(/; Expires=/);
  });

  it('the refresh token is only in the cookie, and the database keeps only its hash', async () => {
    const res = await login({ email: ana.email, password: ana.password }).expect(200);
    const token = decodeURIComponent(refreshCookieOf(res)!.split(';')[0].split('=')[1]);
    const [sessionId, secret] = token.split('.');

    expect(res.text).not.toContain(secret);
    const session = await prisma.session.findUniqueOrThrow({ where: { id: sessionId } });
    expect(session.tokenHash).toBe(hashRefreshSecret(secret));
    expect(session.tokenHash).not.toContain(secret);
  });

  it('each sign-in is its own session (one per device)', async () => {
    const before = await prisma.session.count({ where: { userId: anaId } });
    await login({ email: ana.email, password: ana.password }).expect(200);
    await login({ email: ana.email, password: ana.password }).expect(200);
    expect(await prisma.session.count({ where: { userId: anaId } })).toBe(before + 2);
  });

  it('the email is not case-sensitive', async () => {
    await login({ email: '  ANA@Example.com', password: ana.password }).expect(200);
  });

  describe('refused', () => {
    it('a wrong password and an unknown email get exactly the same answer', async () => {
      const wrongPassword = await login({ email: ana.email, password: 'wrong password!' }).expect(
        401,
      );
      const unknownEmail = await login({ email: 'nobody@example.com', password: 'x' }).expect(401);

      // Everything but the request id, which differs per request.
      const without = (res: request.Response) => ({
        ...(res.body as ProblemDetails),
        requestId: '',
      });
      expect(without(wrongPassword)).toEqual(without(unknownEmail));
      expect(without(wrongPassword)).toMatchObject({ detail: 'Email or password is incorrect.' });
      expect(refreshCookieOf(wrongPassword)).toBeUndefined();
    });

    it('an unknown email takes about as long as a wrong password (a hash is checked anyway)', async () => {
      const time = async (body: object) => {
        const start = performance.now();
        await login(body).expect(401);
        return performance.now() - start;
      };
      await time({ email: 'warm-up@example.com', password: 'x' }); // the dummy hash is made once
      const wrong = await time({ email: ana.email, password: 'wrong password!' });
      const unknown = await time({ email: 'nobody@example.com', password: 'wrong password!' });
      // Without the dummy check an unknown email answers ~10x faster. Loose bounds: CI is noisy.
      expect(unknown).toBeGreaterThan(wrong * 0.4);
    });

    it('no session is created for a failed sign-in', async () => {
      const before = await prisma.session.count();
      await login({ email: ana.email, password: 'wrong password!' }).expect(401);
      expect(await prisma.session.count()).toBe(before);
    });

    it('a missing password → 400', async () => {
      await login({ email: ana.email }).expect(400);
    });
  });
});

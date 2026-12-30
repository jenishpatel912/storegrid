// Request validation, the error format and request ids (Step 7, piece 7.1), through the real app.
import { Body, Controller, Get, type INestApplication, Param, Post } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { z } from 'zod';
import { AppModule } from '../src/app.module.js';
import { Public } from '../src/common/public.decorator.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { DatabaseBusyException } from '../src/platform/database/tenant-db.js';

/** The error body, typed (Supertest gives `any`). */
const problemOf = (res: request.Response) => res.body as ProblemDetails;

const createThing = z.strictObject({
  email: z.email(),
  quantity: z.number().int().positive(),
});

/** Exists only in this test: the app has no endpoint with a body yet. */
@Public() // these tests are about errors, not signing in
@Controller('test-only')
class ProbeController {
  @Post('things')
  create(@Body({ schema: createThing }) body: z.infer<typeof createThing>) {
    return body;
  }

  @Get('things/:id')
  find(@Param('id', { schema: z.uuid() }) id: string) {
    return { id };
  }

  @Get('busy')
  busy(): never {
    throw new DatabaseBusyException();
  }

  @Get('crash')
  crash(): never {
    throw new Error('connection to db-internal.example:5432 failed for user app_user');
  }
}

describe('HTTP errors and request ids', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [AppModule],
      controllers: [ProbeController],
    }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false); // the 500 test logs an error on purpose
    setUpApp(app);
    await app.init();
  });
  afterAll(async () => {
    await app.close();
  });

  const http = () => request(app.getHttpServer());

  it('a valid body reaches the handler, parsed by its schema', async () => {
    await http()
      .post('/test-only/things')
      .send({ email: 'ana@example.com', quantity: 2 })
      .expect(201, { email: 'ana@example.com', quantity: 2 });
  });

  it('an invalid body answers 400 listing every wrong field', async () => {
    const res = await http()
      .post('/test-only/things')
      .send({ email: 'not-an-email', quantity: -1 })
      .expect(400)
      .expect('Content-Type', /application\/problem\+json/);

    expect(problemOf(res)).toEqual({
      type: 'about:blank',
      title: 'Bad Request',
      status: 400,
      detail: 'The request is not valid.',
      requestId: res.headers['x-request-id'],
      errors: [
        { in: 'body', field: 'email', message: 'Invalid email address' },
        { in: 'body', field: 'quantity', message: 'Too small: expected number to be >0' },
      ],
    });
  });

  it('an unknown field is an error, not silently dropped', async () => {
    const res = await http()
      .post('/test-only/things')
      .send({ email: 'ana@example.com', quantity: 1, pasword: 'typo' })
      .expect(400);
    expect(problemOf(res).errors).toEqual([
      { in: 'body', field: '', message: 'Unrecognized key: "pasword"' },
    ]);
  });

  it('a path parameter is validated and named', async () => {
    const res = await http().get('/test-only/things/42').expect(400);
    expect(problemOf(res).errors).toEqual([{ in: 'param', field: 'id', message: 'Invalid UUID' }]);
  });

  it('broken JSON answers 400 in the same format', async () => {
    const res = await http()
      .post('/test-only/things')
      .set('Content-Type', 'application/json')
      .send('{"email": ')
      .expect(400);
    expect(problemOf(res)).toMatchObject({ status: 400, title: 'Bad Request' });
    // Body parsing runs before Nest; the request context must already exist (app.setup.ts).
    expect(problemOf(res).requestId).toBe(res.headers['x-request-id']);
    expect(problemOf(res).requestId).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('an unknown route answers 404 in the same format', async () => {
    const res = await http().get('/no-such-route').expect(404);
    expect(problemOf(res)).toMatchObject({ status: 404, title: 'Not Found' });
    expect(res.headers['x-request-id']).toBeDefined();
  });

  it('an unexpected error answers 500 and reveals nothing about our internals', async () => {
    const res = await http().get('/test-only/crash').expect(500);
    expect(problemOf(res)).toEqual({
      type: 'about:blank',
      title: 'Internal Server Error',
      status: 500,
      detail: 'An unexpected error occurred.',
      requestId: res.headers['x-request-id'],
    });
    expect(res.text).not.toMatch(/db-internal|app_user|Error:/);
  });

  it('overload (no free database connection) answers 503 with Retry-After, not a 500', async () => {
    const res = await http().get('/test-only/busy').expect(503).expect('Retry-After', '1');
    expect(problemOf(res)).toMatchObject({
      status: 503,
      title: 'Service Unavailable',
      detail: 'The service is busy. Please try again in a moment.',
    });
  });

  describe('request id', () => {
    it('is a new UUIDv7 when the caller sends none', async () => {
      const res = await http().get('/health/live').expect(200);
      expect(res.headers['x-request-id']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-/);
    });

    it("keeps the caller's id, so one request can be followed across systems", async () => {
      await http()
        .get('/health/live')
        .set('X-Request-Id', 'lb-7f3a.42')
        .expect('X-Request-Id', 'lb-7f3a.42');
    });

    it('replaces an unsafe id (it would be written into our logs)', async () => {
      const res = await http().get('/health/live').set('X-Request-Id', 'x'.repeat(200)).expect(200);
      expect(res.headers['x-request-id']).not.toBe('x'.repeat(200));
    });

    it('is different for every request', async () => {
      const [a, b] = await Promise.all([http().get('/health/live'), http().get('/health/live')]);
      expect(a.headers['x-request-id']).not.toBe(b.headers['x-request-id']);
    });
  });
});

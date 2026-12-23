import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import { PG_POOL } from '../src/platform/database/database.module.js';

async function startApp(pool?: Pool): Promise<INestApplication<App>> {
  const builder = Test.createTestingModule({ imports: [AppModule] });
  if (pool) builder.overrideProvider(PG_POOL).useValue(pool);
  const app = (await builder.compile()).createNestApplication<INestApplication<App>>();
  setUpApp(app);
  await app.init();
  return app;
}

describe('health (real Postgres)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    app = await startApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('GET /health/live answers 200', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200, { status: 'ok' });
  });

  it('GET /health/ready answers 200 when the database answers', async () => {
    await request(app.getHttpServer())
      .get('/health/ready')
      .expect(200, { status: 'ok', checks: { database: 'up' } });
  });
});

describe('health (database unreachable)', () => {
  let app: INestApplication<App>;

  beforeAll(async () => {
    // Port 1 has nothing listening: every connection attempt fails at once.
    app = await startApp(new Pool({ connectionString: 'postgresql://x:y@127.0.0.1:1/none' }));
  });
  afterAll(async () => {
    await app.close();
  });

  it('GET /health/ready answers 503, so a load balancer stops sending traffic', async () => {
    const res = await request(app.getHttpServer()).get('/health/ready').expect(503);
    expect(res.body).toMatchObject({ status: 503, detail: 'The database is not reachable.' });
  });

  it('GET /health/live still answers 200, so the process is not restarted', async () => {
    await request(app.getHttpServer()).get('/health/live').expect(200);
  });
});

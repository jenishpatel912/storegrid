// Products: create and read (Step 10, piece 10.1; R5, R6).
// Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { FieldError } from '../src/common/field-errors.exception.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Person {
  token: string;
  userId: string;
}

interface Product {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  status: string;
  version: number;
  variants: { id: string; title: string; sku: string; priceCents: number; stockQuantity: number }[];
}

interface Summary {
  id: string;
  title: string;
  status: string;
  variantCount: number;
  minPriceCents: number;
  maxPriceCents: number;
  totalStock: number;
}

interface Page {
  products: Summary[];
  nextCursor: string | null;
}

const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';
const mug = (sku = 'mug-blue') => ({
  title: 'Blue Mug',
  variants: [{ title: 'Default', sku, priceCents: 1299, stockQuantity: 12 }],
});

describe('products: create and read', () => {
  let app: INestApplication<App>;
  let ana: Person; // Owner of acme
  let sam: Person; // Staff at acme (products:read and products:write)
  let rita: Person; // "Viewer" at acme: products:read only
  let bob: Person; // Owner of bolt
  let acme: string;
  let bolt: string;

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => {
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${person.token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      post: (path: string, body: object) => auth(http().post(path)).send(body),
    };
  };
  const products = (storeId: string) => `/stores/${storeId}/products`;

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

  const productCount = () => inStore(acme, (tx) => tx.product.count());
  const errorsOf = (res: request.Response) => (res.body as { errors: FieldError[] }).errors;

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();

    const a = await merchant('ana');
    const b = await merchant('bob');
    [ana, bob, acme, bolt] = [a, b, a.storeId, b.storeId];
    [sam, rita] = await Promise.all([merchant('sam'), merchant('rita')]);
    await inStore(acme, async (tx) => {
      const staff = await tx.role.findFirstOrThrow({ where: { name: 'Staff' } });
      const viewer = await tx.role.create({ data: { storeId: acme, name: 'Viewer' } });
      await tx.rolePermission.create({
        data: { storeId: acme, roleId: viewer.id, permissionKey: 'products:read' },
      });
      await tx.membership.createMany({
        data: [
          { storeId: acme, userId: sam.userId, roleId: staff.id },
          { storeId: acme, userId: rita.userId, roleId: viewer.id },
        ],
      });
    });
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('POST /stores/{storeId}/products', () => {
    it('creates a draft with its variant; the slug comes from the title, the SKU is uppercased', async () => {
      const res = await as(ana).post(products(acme), mug()).expect(201);
      expect(res.body).toMatchObject({
        title: 'Blue Mug',
        slug: 'blue-mug',
        description: null,
        status: 'draft',
        version: 1,
        variants: [{ title: 'Default', sku: 'MUG-BLUE', priceCents: 1299, stockQuantity: 12 }],
      });
    });

    it('several variants, an explicit slug and status; stock defaults to 0', async () => {
      const res = await as(sam)
        .post(products(acme), {
          title: 'T-Shirt',
          slug: 'tee',
          description: 'Soft cotton',
          status: 'active',
          variants: [
            { title: 'Small', sku: 'TEE-S', priceCents: 1500 },
            { title: 'Large', sku: 'TEE-L', priceCents: 1700, stockQuantity: 4 },
          ],
        })
        .expect(201);
      const tee = res.body as Product;
      expect(tee).toMatchObject({ slug: 'tee', status: 'active', description: 'Soft cotton' });
      expect(tee.variants.map((v) => [v.sku, v.stockQuantity])).toEqual([
        ['TEE-S', 0],
        ['TEE-L', 4],
      ]);
    });

    it('a slug and a SKU already in use → one 409 naming both fields; nothing is saved', async () => {
      const before = await productCount();
      const res = await as(ana)
        .post(products(acme), {
          title: 'Blue Mug',
          variants: [
            { title: 'New', sku: 'NEW-1', priceCents: 100 },
            { title: 'Old', sku: 'mug-blue', priceCents: 100 },
          ],
        })
        .expect(409);
      expect(errorsOf(res).map((e) => e.field)).toEqual(['slug', 'variants.1.sku']);
      expect(await productCount()).toBe(before);
    });

    it('another store may use the same slug and SKU', async () => {
      await as(bob).post(products(bolt), mug()).expect(201);
    });

    it('a title that gives no slug → 400 on slug; with a slug chosen → 201', async () => {
      const tea = { title: '茶杯', variants: [{ title: 'Default', sku: 'TEA', priceCents: 900 }] };
      const res = await as(ana).post(products(acme), tea).expect(400);
      expect(errorsOf(res).map((e) => e.field)).toEqual(['slug']);
      await as(ana)
        .post(products(acme), { ...tea, slug: 'tea-cup' })
        .expect(201);
    });

    const variant = { title: 'V', sku: 'X-1', priceCents: 100 };
    it.each([
      ['no variants', { title: 'X', variants: [] }],
      ['no variants field', { title: 'X' }],
      [
        '101 variants',
        {
          title: 'X',
          variants: Array.from({ length: 101 }, (_, i) => ({ ...variant, sku: `X-${i}` })),
        },
      ],
      [
        'the same SKU twice (in any case)',
        {
          title: 'X',
          variants: [variant, { ...variant, sku: 'x-1' }],
        },
      ],
      ['a negative price', { title: 'X', variants: [{ ...variant, priceCents: -1 }] }],
      [
        'a price that is not whole cents',
        { title: 'X', variants: [{ ...variant, priceCents: 12.5 }] },
      ],
      ['negative stock', { title: 'X', variants: [{ ...variant, stockQuantity: -1 }] }],
      ['a title over 200 characters', { title: 'x'.repeat(201), variants: [variant] }],
      ['a slug with spaces', { title: 'X', slug: 'blue mug', variants: [variant] }],
      ['an unknown status', { title: 'X', status: 'deleted', variants: [variant] }],
      ['an unknown field', { title: 'X', version: 7, variants: [variant] }],
    ])('%s → 400', async (_, body) => {
      await as(ana).post(products(acme), body).expect(400);
    });

    it('two creates with the same slug at the same moment: exactly one is saved', async () => {
      const results = await Promise.all(
        ['RACE-1', 'RACE-2'].map((sku) =>
          as(ana).post(products(acme), {
            title: 'Race',
            variants: [{ title: 'Default', sku, priceCents: 1 }],
          }),
        ),
      );
      expect(results.map((r) => r.status).sort()).toEqual([201, 409]);
    });

    it('products:write is needed: a viewer gets 403, another store 403', async () => {
      await as(rita).post(products(acme), mug('VIEWER-1')).expect(403);
      await as(bob).post(products(acme), mug('BOB-1')).expect(403);
    });
  });

  describe('GET /stores/{storeId}/products/{productId}', () => {
    it('returns the product with its variants; a viewer may read', async () => {
      const list = (await as(ana).get(products(acme)).expect(200)).body as Page;
      const tee = list.products.find((p) => p.title === 'T-Shirt');
      const res = await as(rita)
        .get(`${products(acme)}/${tee?.id}`)
        .expect(200);
      expect((res.body as Product).variants.map((v) => v.title)).toEqual(['Small', 'Large']);
    });

    it("unknown → 404; another store's product, through your own store → 404; not a UUID → 400", async () => {
      await as(ana)
        .get(`${products(acme)}/${NOBODY}`)
        .expect(404);
      const boltMug = ((await as(bob).get(products(bolt)).expect(200)).body as Page).products[0];
      await as(ana)
        .get(`${products(acme)}/${boltMug?.id}`)
        .expect(404);
      await as(ana)
        .get(`${products(acme)}/blue-mug`)
        .expect(400);
    });
  });

  describe('GET /stores/{storeId}/products', () => {
    it('newest first, with a summary per product', async () => {
      const list = ((await as(ana).get(products(acme)).expect(200)).body as Page).products;
      expect(list.map((p) => p.title)).toEqual(['Race', '茶杯', 'T-Shirt', 'Blue Mug']);
      expect(list.find((p) => p.title === 'T-Shirt')).toMatchObject({
        variantCount: 2,
        minPriceCents: 1500,
        maxPriceCents: 1700,
        totalStock: 4,
      });
    });

    it('filters by status', async () => {
      const active = (
        await as(ana)
          .get(`${products(acme)}?status=active`)
          .expect(200)
      ).body as Page;
      expect(active.products.map((p) => p.title)).toEqual(['T-Shirt']);
      await as(ana)
        .get(`${products(acme)}?status=gone`)
        .expect(400);
    });

    it('pages of 50: every product exactly once, then nextCursor is null', async () => {
      for (let i = 0; i < 52; i++) {
        await as(ana)
          .post(products(acme), {
            title: `Bulk ${i}`,
            variants: [{ title: 'Default', sku: `BULK-${i}`, priceCents: 100 }],
          })
          .expect(201);
      }
      const first = (await as(ana).get(products(acme)).expect(200)).body as Page;
      expect(first.products).toHaveLength(50);
      expect(first.products[0]?.title).toBe('Bulk 51');
      const second = (
        await as(ana)
          .get(`${products(acme)}?after=${first.nextCursor}`)
          .expect(200)
      ).body as Page;
      expect(second.nextCursor).toBeNull();
      const ids = [...first.products, ...second.products].map((p) => p.id);
      expect(new Set(ids).size).toBe(ids.length);
      expect(ids).toHaveLength(await productCount());
    });

    it('a viewer may list; Staff of another store may not; each store sees only its own', async () => {
      await as(rita).get(products(acme)).expect(200);
      await as(bob).get(products(acme)).expect(403);
      const boltList = ((await as(bob).get(products(bolt)).expect(200)).body as Page).products;
      expect(boltList.map((p) => p.title)).toEqual(['Blue Mug']);
    });
  });
});

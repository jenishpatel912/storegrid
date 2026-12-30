// Stock adjustments and deleting products (Step 10, piece 10.3; R5, R7).
// Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { FieldError } from '../src/common/field-errors.exception.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Person {
  token: string;
  userId: string;
}

interface Product {
  id: string;
  version: number;
  variants: { id: string; title: string; sku: string; stockQuantity: number }[];
}

interface StockLevel {
  variantId: string;
  stockQuantity: number;
}

const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';

describe('stock and deleting products', () => {
  let app: INestApplication<App>;
  let ana: Person; // Owner of acme
  let rita: Person; // products:read only
  let bob: Person; // Owner of bolt
  let acme: string;
  let bolt: string;
  let skuCounter = 0;
  let orderCounter = 0;

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => {
    const auth = (req: request.Test) => req.set('Authorization', `Bearer ${person.token}`);
    return {
      get: (path: string) => auth(http().get(path)),
      post: (path: string, body: object) => auth(http().post(path)).send(body),
      patch: (path: string, body: object) => auth(http().patch(path)).send(body),
      delete: (path: string) => auth(http().delete(path)),
    };
  };
  const productPath = (id: string, storeId = acme) => `/stores/${storeId}/products/${id}`;
  const stockPath = (p: Product, index = 0, storeId = acme) =>
    `${productPath(p.id, storeId)}/variants/${p.variants[index]?.id}/stock-adjustments`;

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

  async function newProduct(stock: number[] = [5], storeId = acme): Promise<Product> {
    const res = await as(storeId === acme ? ana : bob)
      .post(`/stores/${storeId}/products`, {
        title: `Product ${++skuCounter}`,
        variants: stock.map((stockQuantity, i) => ({
          title: `V${i}`,
          sku: `SKU-${skuCounter}-${i}`,
          priceCents: 1000,
          stockQuantity,
        })),
      })
      .expect(201);
    return res.body as Product;
  }

  const adjust = (p: Product, change: unknown, index = 0) =>
    as(ana).post(stockPath(p, index), { change });
  const stockOf = (res: request.Response) => (res.body as StockLevel).stockQuantity;
  const load = async (id: string) =>
    (await as(ana).get(productPath(id)).expect(200)).body as Product;

  /** What checkout (Step 12) will do: an order that points to the variant. */
  async function orderOf(p: Product, index = 0) {
    const v = p.variants[index];
    await inStore(acme, async (tx) => {
      const order = await tx.order.create({
        data: {
          storeId: acme,
          orderNumber: ++orderCounter,
          customerEmail: 'shopper@example.com',
          shippingAddress: { city: 'Lisbon' },
          currency: 'USD',
          totalCents: 1000,
          idempotencyKey: `key-${orderCounter}`,
          cartId: NOBODY,
        },
      });
      await tx.orderItem.create({
        data: {
          storeId: acme,
          orderId: order.id,
          variantId: v?.id ?? NOBODY,
          productTitle: 'Snapshot',
          variantTitle: v?.title ?? '',
          sku: v?.sku ?? '',
          unitPriceCents: 1000,
          quantity: 1,
        },
      });
    });
  }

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
    rita = await merchant('rita');
    await inStore(acme, async (tx) => {
      const viewer = await tx.role.create({ data: { storeId: acme, name: 'Viewer' } });
      await tx.rolePermission.create({
        data: { storeId: acme, roleId: viewer.id, permissionKey: 'products:read' },
      });
      await tx.membership.create({
        data: { storeId: acme, userId: rita.userId, roleId: viewer.id },
      });
    });
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('POST …/variants/{variantId}/stock-adjustments', () => {
    it('+5 then -3: answers the new stock each time; the version does not move', async () => {
      const p = await newProduct([0]);
      const plus = await adjust(p, 5).expect(200);
      expect(plus.body).toEqual({ variantId: p.variants[0]?.id, stockQuantity: 5 });
      expect(stockOf(await adjust(p, -3).expect(200))).toBe(2);
      expect(await load(p.id)).toMatchObject({ version: 1, variants: [{ stockQuantity: 2 }] });
    });

    it('below 0 → 409 "Only N in stock." and nothing changes', async () => {
      const p = await newProduct([5]);
      const res = await adjust(p, -10).expect(409);
      expect((res.body as ProblemDetails).detail).toBe('Only 5 in stock.');
      expect((await load(p.id)).variants[0]?.stockQuantity).toBe(5);
      expect(stockOf(await adjust(p, -5).expect(200))).toBe(0);
    });

    it('above 1,000,000 → 409; exactly 1,000,000 is fine', async () => {
      const p = await newProduct([999_999]);
      await adjust(p, 2).expect(409);
      expect(stockOf(await adjust(p, 1).expect(200))).toBe(1_000_000);
    });

    it('20 adjustments of +1 at the same moment: all 20 count', async () => {
      const p = await newProduct([0]);
      const results = await Promise.all(Array.from({ length: 20 }, () => adjust(p, 1)));
      expect(results.every((r) => r.status === 200)).toBe(true);
      expect((await load(p.id)).variants[0]?.stockQuantity).toBe(20);
    });

    it('10 times -1 at the same moment on stock 4: exactly 4 succeed, stock ends at 0', async () => {
      const p = await newProduct([4]);
      const results = await Promise.all(Array.from({ length: 10 }, () => adjust(p, -1)));
      expect(results.filter((r) => r.status === 200)).toHaveLength(4);
      expect(results.filter((r) => r.status === 409)).toHaveLength(6);
      expect((await load(p.id)).variants[0]?.stockQuantity).toBe(0);
    });

    it('only the variant you name changes', async () => {
      const p = await newProduct([5, 5]);
      await adjust(p, 1, 1).expect(200);
      expect((await load(p.id)).variants.map((v) => v.stockQuantity)).toEqual([5, 6]);
    });

    it.each([
      ['0', 0],
      ['not whole', 1.5],
      ['a string', '5'],
      ['too big', 1_000_001],
    ])('change %s → 400', async (_, change) => {
      const p = await newProduct();
      await adjust(p, change).expect(400);
    });

    it('"set to" is not offered: {stockQuantity} → 400', async () => {
      const p = await newProduct();
      await as(ana).post(stockPath(p), { stockQuantity: 9 }).expect(400);
    });

    it("unknown variant, another product's variant, another store's → 404; a viewer → 403", async () => {
      const p = await newProduct();
      const other = await newProduct();
      await as(ana)
        .post(`${productPath(p.id)}/variants/${NOBODY}/stock-adjustments`, { change: 1 })
        .expect(404);
      await as(ana)
        .post(`${productPath(p.id)}/variants/${other.variants[0]?.id}/stock-adjustments`, {
          change: 1,
        })
        .expect(404);
      const boltProduct = await newProduct([5], bolt);
      await as(ana)
        .post(
          `${productPath(boltProduct.id)}/variants/${boltProduct.variants[0]?.id}/stock-adjustments`,
          {
            change: -5,
          },
        )
        .expect(404);
      await as(rita).post(stockPath(p), { change: 1 }).expect(403);
      expect((await as(bob).get(productPath(boltProduct.id, bolt)).expect(200)).body).toMatchObject(
        {
          variants: [{ stockQuantity: 5 }],
        },
      );
      expect((await load(other.id)).variants[0]?.stockQuantity).toBe(5);
    });

    it('an edit from the version you loaded still saves after stock changed (stock is not in the version)', async () => {
      const p = await newProduct([5]);
      await adjust(p, -1).expect(200);
      await as(ana).patch(productPath(p.id), { version: 1, title: 'Typo fixed' }).expect(200);
    });
  });

  describe('DELETE /stores/{storeId}/products/{productId}?version=', () => {
    it('→ 204; the product and its variants are gone', async () => {
      const p = await newProduct([1, 2]);
      await as(ana)
        .delete(`${productPath(p.id)}?version=1`)
        .expect(204);
      await as(ana).get(productPath(p.id)).expect(404);
      expect(
        await inStore(acme, (tx) => tx.productVariant.count({ where: { productId: p.id } })),
      ).toBe(0);
    });

    it('a stale version → 409 on the query field; the product stays', async () => {
      const p = await newProduct();
      await as(ana).patch(productPath(p.id), { version: 1, title: 'Changed' }).expect(200);
      const res = await as(ana)
        .delete(`${productPath(p.id)}?version=1`)
        .expect(409);
      expect((res.body as { errors: FieldError[] }).errors).toEqual([
        { in: 'query', field: 'version', message: 'The product is now at version 2.' },
      ]);
      await as(ana).get(productPath(p.id)).expect(200);
    });

    it('no version → 400; unknown → 404; another store’s → 404; a viewer → 403', async () => {
      const p = await newProduct();
      await as(ana).delete(productPath(p.id)).expect(400);
      await as(ana)
        .delete(`${productPath(NOBODY)}?version=1`)
        .expect(404);
      const boltProduct = await newProduct([5], bolt);
      await as(ana)
        .delete(`${productPath(boltProduct.id)}?version=1`)
        .expect(404);
      await as(rita)
        .delete(`${productPath(p.id)}?version=1`)
        .expect(403);
      await as(bob).get(productPath(boltProduct.id, bolt)).expect(200);
      await as(ana).get(productPath(p.id)).expect(200);
    });

    it('once ordered → 409 "archive instead"; archiving it works', async () => {
      const p = await newProduct([3, 3]);
      await orderOf(p, 1);
      const res = await as(ana)
        .delete(`${productPath(p.id)}?version=1`)
        .expect(409);
      expect((res.body as ProblemDetails).detail).toBe(
        'This product has orders. Archive the product instead.',
      );
      expect((await load(p.id)).variants).toHaveLength(2);
      await as(ana).patch(productPath(p.id), { version: 1, status: 'archived' }).expect(200);
    });

    it('an ordered variant cannot be deleted either → 409; the version stays', async () => {
      const p = await newProduct([3, 3]);
      await orderOf(p, 0);
      const res = await as(ana)
        .delete(`${productPath(p.id)}/variants/${p.variants[0]?.id}?version=1`)
        .expect(409);
      expect((res.body as ProblemDetails).detail).toBe(
        'This variant has orders. Archive the product instead.',
      );
      expect(await load(p.id)).toMatchObject({ version: 1 });
      expect((await load(p.id)).variants).toHaveLength(2);
    });

    it('two deletes from the same version at the same moment: one 204, one 404', async () => {
      const p = await newProduct();
      const results = await Promise.all(
        [1, 2].map(() => as(ana).delete(`${productPath(p.id)}?version=1`)),
      );
      expect(results.map((r) => r.status).sort()).toEqual([204, 404]);
    });
  });
});

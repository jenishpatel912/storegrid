// The shopper's cart: change a quantity, remove a line, and what a line says when the seller
// changes the product (Step 11, piece 11.3; R10). Against the real Postgres, through the real app.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { resetTestDatabase } from './helpers/database.js';

interface Cart {
  id: string;
  items: { variantId: string; variantTitle: string; quantity: number; status: string }[];
  totalCents: number;
}

interface Product {
  id: string;
  version: number;
  variants: { id: string }[];
}

const NOBODY = '7d4c5f0e-3b9a-4c1e-9f6a-2b8d1e0c4a7f';

describe('storefront: changing the cart (R10)', () => {
  let app: INestApplication<App>;
  let anaToken: string;
  let acme: string;
  let skuCounter = 0;

  const http = () => request(app.getHttpServer());
  const carts = (store = 'acme-shop') => `/storefront/${store}/carts`;
  const item = (cartId: string, variantId: string | undefined, store?: string) =>
    `${carts(store)}/${cartId}/items/${variantId}`;
  const setQuantity = (
    cartId: string,
    variantId: string | undefined,
    quantity: unknown,
    store?: string,
  ) =>
    http()
      .patch(item(cartId, variantId, store))
      .send({ quantity });
  const remove = (cartId: string, variantId: string | undefined, store?: string) =>
    http().delete(item(cartId, variantId, store));
  const read = async (cartId: string) =>
    (await http().get(`${carts()}/${cartId}`).expect(200)).body as Cart;
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;

  /** The seller, through the dashboard API. */
  const dashboard = {
    patch: (path: string, body: object) =>
      http()
        .patch(`/stores/${acme}/products/${path}`)
        .set('Authorization', `Bearer ${anaToken}`)
        .send(body),
    post: (path: string, body: object) =>
      http()
        .post(`/stores/${acme}/products/${path}`)
        .set('Authorization', `Bearer ${anaToken}`)
        .send(body),
    delete: (path: string) =>
      http().delete(`/stores/${acme}/products/${path}`).set('Authorization', `Bearer ${anaToken}`),
  };

  async function signUp(name: string): Promise<{ token: string; storeId: string }> {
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
    const body = res.body as { accessToken: string; store: { id: string } };
    return { token: body.accessToken, storeId: body.store.id };
  }

  async function product(stock: number[] = [20], price = 1000): Promise<Product> {
    const res = await http()
      .post(`/stores/${acme}/products`)
      .set('Authorization', `Bearer ${anaToken}`)
      .send({
        title: `Product ${++skuCounter}`,
        status: 'active',
        variants: stock.map((stockQuantity, i) => ({
          title: `V${i}`,
          sku: `SKU-${skuCounter}-${i}`,
          priceCents: price,
          stockQuantity,
        })),
      })
      .expect(201);
    return res.body as Product;
  }

  /** A cart holding `quantity` of each of the product's variants. */
  async function cartWith(p: Product, quantity = 1): Promise<Cart> {
    const [first, ...rest] = p.variants;
    const cart = (await http().post(carts()).send({ variantId: first?.id, quantity }).expect(201))
      .body as Cart;
    for (const v of rest) {
      await http()
        .post(`${carts()}/${cart.id}/items`)
        .send({ variantId: v.id, quantity })
        .expect(200);
    }
    return cart;
  }

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    const a = await signUp('acme');
    [anaToken, acme] = [a.token, a.storeId];
    await signUp('bolt');
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('PATCH …/carts/{cartId}/items/{variantId}', () => {
    it('sets the quantity (not adds); the same number twice changes nothing', async () => {
      const p = await product([20], 500);
      const cart = await cartWith(p, 3);
      const res = await setQuantity(cart.id, p.variants[0]?.id, 5).expect(200);
      expect(res.body).toMatchObject({ items: [{ quantity: 5 }], totalCents: 2500 });
      await setQuantity(cart.id, p.variants[0]?.id, 5).expect(200);
      expect((await read(cart.id)).items[0]?.quantity).toBe(5);
    });

    it('more than in stock → 409 "Only N available."; the line stays as it was', async () => {
      const p = await product([4]);
      const cart = await cartWith(p, 2);
      expect(detail(await setQuantity(cart.id, p.variants[0]?.id, 5).expect(409))).toBe(
        'Only 4 available.',
      );
      expect((await read(cart.id)).items[0]?.quantity).toBe(2);
    });

    it.each([
      ['0 (remove the line instead)', 0],
      ['100', 100],
      ['not whole', 2.5],
      ['a string', '3'],
    ])('quantity %s → 400', async (_, quantity) => {
      const p = await product();
      const cart = await cartWith(p);
      await setQuantity(cart.id, p.variants[0]?.id, quantity).expect(400);
    });

    it('a variant that is not in the cart → 404; an unknown cart → 404', async () => {
      const p = await product([5, 5]);
      const other = await product();
      const cart = await cartWith({ ...p, variants: [p.variants[0] ?? { id: NOBODY }] });
      expect(detail(await setQuantity(cart.id, p.variants[1]?.id, 1).expect(404))).toBe(
        'This item is not in the cart.',
      );
      await setQuantity(cart.id, other.variants[0]?.id, 1).expect(404);
      await setQuantity(cart.id, NOBODY, 1).expect(404);
      expect(detail(await setQuantity(NOBODY, p.variants[0]?.id, 1).expect(404))).toBe(
        'Cart not found.',
      );
    });
  });

  describe('DELETE …/carts/{cartId}/items/{variantId}', () => {
    it('removes the line → 200 with the cart; again → 404', async () => {
      const p = await product([5, 5]);
      const cart = await cartWith(p);
      const res = await remove(cart.id, p.variants[0]?.id).expect(200);
      expect((res.body as Cart).items.map((i) => i.variantTitle)).toEqual(['V1']);
      await remove(cart.id, p.variants[0]?.id).expect(404);
    });

    it('an unknown cart → 404 "Cart not found." (not "not in the cart")', async () => {
      const p = await product();
      expect(detail(await remove(NOBODY, p.variants[0]?.id).expect(404))).toBe('Cart not found.');
    });

    it('removing the last line leaves an empty cart that can be filled again', async () => {
      const p = await product();
      const cart = await cartWith(p);
      const res = await remove(cart.id, p.variants[0]?.id).expect(200);
      expect(res.body).toMatchObject({ id: cart.id, items: [], totalCents: 0 });
      await http()
        .post(`${carts()}/${cart.id}/items`)
        .send({ variantId: p.variants[0]?.id })
        .expect(200);
    });

    it('5 removes of the same line at the same moment: one 200, four 404', async () => {
      const p = await product();
      const cart = await cartWith(p);
      const results = await Promise.all(
        [1, 2, 3, 4, 5].map(() => remove(cart.id, p.variants[0]?.id)),
      );
      expect(results.map((r) => r.status).sort()).toEqual([200, 404, 404, 404, 404]);
    });

    it("acme's cart through bolt's address → 404, and nothing changes", async () => {
      const p = await product();
      const cart = await cartWith(p, 2);
      await setQuantity(cart.id, p.variants[0]?.id, 1, 'bolt-shop').expect(404);
      await remove(cart.id, p.variants[0]?.id, 'bolt-shop').expect(404);
      expect((await read(cart.id)).items[0]?.quantity).toBe(2);
    });
  });

  describe('when the seller changes the product, the cart says so', () => {
    it('archived → "unavailable", out of the total; it can be removed, not changed', async () => {
      const keep = await product([10], 300);
      const gone = await product([10], 700);
      const cart = await cartWith(keep, 1);
      await http()
        .post(`${carts()}/${cart.id}/items`)
        .send({ variantId: gone.variants[0]?.id })
        .expect(200);
      await dashboard.patch(gone.id, { version: 1, status: 'archived' }).expect(200);

      const now = await read(cart.id);
      expect(now.items.map((i) => [i.variantId, i.status])).toEqual([
        [keep.variants[0]?.id, 'ok'],
        [gone.variants[0]?.id, 'unavailable'],
      ]);
      expect(now.totalCents).toBe(300);
      expect(detail(await setQuantity(cart.id, gone.variants[0]?.id, 1).expect(409))).toBe(
        'This product is not available.',
      );
      await remove(cart.id, gone.variants[0]?.id).expect(200);
    });

    it('stock sold down → "not_enough_stock"; lowering the quantity makes it "ok"', async () => {
      const p = await product([5], 200);
      const cart = await cartWith(p, 4);
      await dashboard
        .post(`${p.id}/variants/${p.variants[0]?.id}/stock-adjustments`, { change: -3 })
        .expect(200);

      const short = await read(cart.id);
      expect(short.items[0]).toMatchObject({ quantity: 4, status: 'not_enough_stock' });
      expect(short.totalCents).toBe(800);
      expect(detail(await setQuantity(cart.id, p.variants[0]?.id, 3).expect(409))).toBe(
        'Only 2 available.',
      );
      const fixed = (await setQuantity(cart.id, p.variants[0]?.id, 2).expect(200)).body as Cart;
      expect(fixed.items[0]).toMatchObject({ quantity: 2, status: 'ok' });
    });

    it('a deleted variant leaves the cart by itself', async () => {
      const p = await product([5, 5]);
      const cart = await cartWith(p);
      await dashboard.delete(`${p.id}/variants/${p.variants[0]?.id}?version=1`).expect(200);
      expect((await read(cart.id)).items.map((i) => i.variantTitle)).toEqual(['V1']);
    });

    it('a deleted product empties its lines from the cart', async () => {
      const p = await product();
      const cart = await cartWith(p);
      await dashboard.delete(`${p.id}?version=1`).expect(204);
      expect(await read(cart.id)).toMatchObject({ items: [], totalCents: 0 });
    });
  });
});

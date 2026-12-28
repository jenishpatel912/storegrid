// The shopper's cart: create, read, add (Step 11, piece 11.2; R10).
// Against the real Postgres, through the real app. Shoppers never sign in in this file.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Cart {
  id: string;
  currency: string;
  items: {
    variantId: string;
    productTitle: string;
    productSlug: string;
    variantTitle: string;
    priceCents: number;
    quantity: number;
    lineTotalCents: number;
    status: string;
  }[];
  totalCents: number;
}

interface Product {
  id: string;
  version: number;
  variants: { id: string }[];
}

const NOBODY = '7d4c5f0e-3b9a-4c1e-9f6a-2b8d1e0c4a7f';

describe('storefront: the cart (R10)', () => {
  let app: INestApplication<App>;
  let anaToken: string;
  let bobToken: string;
  let acme: string;
  let bolt: string;
  let skuCounter = 0;

  const http = () => request(app.getHttpServer());
  const carts = (store = 'acme-shop') => `/storefront/${store}/carts`;
  const newCart = (variantId: string | undefined, quantity?: number, store?: string) =>
    http().post(carts(store)).send({ variantId, quantity });
  const addTo = (
    cartId: string,
    variantId: string | undefined,
    quantity?: number,
    store?: string,
  ) =>
    http()
      .post(`${carts(store)}/${cartId}/items`)
      .send({ variantId, quantity });
  const read = async (cartId: string) =>
    (await http().get(`${carts()}/${cartId}`).expect(200)).body as Cart;
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;

  async function merchant(name: string): Promise<{ token: string; storeId: string }> {
    const res = await http()
      .post('/auth/signup')
      .send({
        email: `${name}@example.com`,
        password: 'a long passphrase',
        storeName: `${name} shop`,
        storeSlug: `${name}-shop`,
        currency: name === 'acme' ? 'EUR' : 'USD',
      })
      .expect(201);
    const body = res.body as { accessToken: string; store: { id: string } };
    return { token: body.accessToken, storeId: body.store.id };
  }

  async function product(
    title: string,
    options: { status?: string; stock?: number[]; price?: number; who?: 'acme' | 'bolt' } = {},
  ): Promise<Product> {
    const who = options.who ?? 'acme';
    const res = await http()
      .post(`/stores/${who === 'acme' ? acme : bolt}/products`)
      .set('Authorization', `Bearer ${who === 'acme' ? anaToken : bobToken}`)
      .send({
        title,
        status: options.status ?? 'active',
        variants: (options.stock ?? [20]).map((stockQuantity, i) => ({
          title: `V${i}`,
          sku: `SKU-${++skuCounter}`,
          priceCents: options.price ?? 1000,
          stockQuantity,
        })),
      })
      .expect(201);
    return res.body as Product;
  }

  const inStore = <T>(storeId: string, fn: (tx: TenantTx) => Promise<T>) =>
    app.get(StoreContext).run({ storeId }, () => app.get(TenantDb).run<T>(fn));
  const cartCount = () => inStore(acme, (tx) => tx.cart.count());

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();

    const a = await merchant('acme');
    const b = await merchant('bolt');
    [anaToken, acme, bobToken, bolt] = [a.token, a.storeId, b.token, b.storeId];
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('POST /storefront/{storeSlug}/carts', () => {
    it('→ 201: a cart with its first item, current price, total and the store currency', async () => {
      const mug = await product('Blue Mug', { price: 1299 });
      const res = await newCart(mug.variants[0]?.id, 2).expect(201);
      const cart = res.body as Cart;
      expect(cart).toEqual({
        id: expect.any(String) as string,
        currency: 'EUR',
        items: [
          {
            variantId: mug.variants[0]?.id,
            productTitle: 'Blue Mug',
            productSlug: 'blue-mug',
            variantTitle: 'V0',
            priceCents: 1299,
            quantity: 2,
            lineTotalCents: 2598,
            status: 'ok',
          },
        ],
        totalCents: 2598,
      });
    });

    it('the cart id is a random UUIDv4 (it is the shopper’s key), not a time-based v7', async () => {
      const p = await product('Key');
      const ids = await Promise.all(
        [1, 2, 3].map(async () => ((await newCart(p.variants[0]?.id).expect(201)).body as Cart).id),
      );
      for (const id of ids) expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab]/);
    });

    it('quantity defaults to 1', async () => {
      const p = await product('One');
      const cart = (await newCart(p.variants[0]?.id).expect(201)).body as Cart;
      expect(cart.items[0]?.quantity).toBe(1);
    });

    it('a refused first item leaves no empty cart behind', async () => {
      const draft = await product('Draft', { status: 'draft' });
      const before = await cartCount();
      await newCart(draft.variants[0]?.id).expect(409);
      await newCart(NOBODY).expect(404);
      expect(await cartCount()).toBe(before);
    });

    it.each([
      ['no variant', (_id: string) => ({ quantity: 1 })],
      ['quantity 0', (id: string) => ({ variantId: id, quantity: 0 })],
      ['quantity 100', (id: string) => ({ variantId: id, quantity: 100 })],
      ['quantity 1.5', (id: string) => ({ variantId: id, quantity: 1.5 })],
      ['a price sent along', (id: string) => ({ variantId: id, priceCents: 1 })],
    ])('%s → 400', async (_, body) => {
      const p = await product(`Bad ${skuCounter}`);
      await http()
        .post(carts())
        .send(body(p.variants[0]?.id ?? NOBODY))
        .expect(400);
    });

    it('an unknown store → 404 "Store not found."', async () => {
      const p = await product('Somewhere');
      expect(detail(await newCart(p.variants[0]?.id, 1, 'nobody-shop').expect(404))).toBe(
        'Store not found.',
      );
    });
  });

  describe('what may go in a cart', () => {
    it('a draft, an archived or a sold-out product → 409 "This product is not available."', async () => {
      const draft = await product('D', { status: 'draft' });
      const archived = await product('A', { status: 'archived' });
      const soldOut = await product('S', { stock: [0] });
      for (const p of [draft, archived, soldOut]) {
        expect(detail(await newCart(p.variants[0]?.id).expect(409))).toBe(
          'This product is not available.',
        );
      }
    });

    it('more than in stock → 409 "Only N available.", also when adding to what is in the cart', async () => {
      const p = await product('Few', { stock: [3] });
      expect(detail(await newCart(p.variants[0]?.id, 4).expect(409))).toBe('Only 3 available.');
      const cart = (await newCart(p.variants[0]?.id, 2).expect(201)).body as Cart;
      expect(detail(await addTo(cart.id, p.variants[0]?.id, 2).expect(409))).toBe(
        'Only 3 available.',
      );
      expect((await read(cart.id)).items[0]?.quantity).toBe(2);
    });

    it("another store's product → 404, as if it did not exist", async () => {
      const boltThing = await product('Bolt thing', { who: 'bolt' });
      await newCart(boltThing.variants[0]?.id).expect(404);
    });
  });

  describe('POST …/carts/{cartId}/items', () => {
    it('adds: the same variant again raises the quantity, another variant is a new line', async () => {
      const tee = await product('T-Shirt', { stock: [20, 20], price: 1500 });
      const cart = (await newCart(tee.variants[0]?.id, 1).expect(201)).body as Cart;
      await addTo(cart.id, tee.variants[0]?.id, 2).expect(200);
      const res = await addTo(cart.id, tee.variants[1]?.id).expect(200);
      expect((res.body as Cart).items.map((i) => [i.variantTitle, i.quantity])).toEqual([
        ['V0', 3],
        ['V1', 1],
      ]);
      expect((res.body as Cart).totalCents).toBe(4 * 1500);
    });

    it('10 adds of 1 at the same moment: all 10 count', async () => {
      const p = await product('Popular', { stock: [50] });
      const cart = (await newCart(p.variants[0]?.id).expect(201)).body as Cart;
      const results = await Promise.all(
        Array.from({ length: 10 }, () => addTo(cart.id, p.variants[0]?.id, 1)),
      );
      expect(results.every((r) => r.status === 200)).toBe(true);
      expect((await read(cart.id)).items[0]?.quantity).toBe(11);
    });

    it('10 adds at once, but only room for 4 more in stock: exactly 4 succeed', async () => {
      const p = await product('Scarce', { stock: [5] });
      const cart = (await newCart(p.variants[0]?.id).expect(201)).body as Cart;
      const results = await Promise.all(
        Array.from({ length: 10 }, () => addTo(cart.id, p.variants[0]?.id, 1)),
      );
      expect(results.filter((r) => r.status === 200)).toHaveLength(4);
      expect((await read(cart.id)).items[0]?.quantity).toBe(5);
    });

    it('at most 99 of one item → 409', async () => {
      const p = await product('Bulk', { stock: [500] });
      const cart = (await newCart(p.variants[0]?.id, 99).expect(201)).body as Cart;
      expect(detail(await addTo(cart.id, p.variants[0]?.id, 1).expect(409))).toBe(
        'At most 99 of one item.',
      );
    });

    it('at most 50 different items → 409 for the 51st; more of one already there is fine', async () => {
      const big = await product('Big', { stock: Array.from({ length: 51 }, () => 5) });
      const [first, ...rest] = big.variants;
      const cart = (await newCart(first?.id).expect(201)).body as Cart;
      for (const v of rest.slice(0, 49)) await addTo(cart.id, v.id).expect(200);
      expect(detail(await addTo(cart.id, rest[49]?.id).expect(409))).toBe(
        'A cart holds at most 50 different items.',
      );
      await addTo(cart.id, first?.id).expect(200);
      expect((await read(cart.id)).items).toHaveLength(50);
    });

    it('an unknown cart → 404 "Cart not found."; a malformed id → 400', async () => {
      const p = await product('Lost');
      expect(detail(await addTo(NOBODY, p.variants[0]?.id).expect(404))).toBe('Cart not found.');
      await http().get(`${carts()}/${NOBODY}`).expect(404);
      await http().get(`${carts()}/not-a-uuid`).expect(400);
    });

    it("acme's cart through bolt's address → 404; bolt's product into acme's cart → 404", async () => {
      const p = await product('Acme cup');
      const boltThing = await product('Bolt cup', { who: 'bolt' });
      const cart = (await newCart(p.variants[0]?.id).expect(201)).body as Cart;
      await http()
        .get(`${carts('bolt-shop')}/${cart.id}`)
        .expect(404);
      await addTo(cart.id, boltThing.variants[0]?.id, 1, 'bolt-shop').expect(404);
      await addTo(cart.id, boltThing.variants[0]?.id).expect(404);
      expect((await read(cart.id)).items).toHaveLength(1);
    });
  });

  describe('GET …/carts/{cartId}', () => {
    it('survives "a reload", and always shows the current price', async () => {
      const p = await product('Lamp', { price: 4000 });
      const cart = (await newCart(p.variants[0]?.id, 2).expect(201)).body as Cart;
      await http()
        .patch(`/stores/${acme}/products/${p.id}/variants/${p.variants[0]?.id}`)
        .set('Authorization', `Bearer ${anaToken}`)
        .send({ version: 1, priceCents: 3500 })
        .expect(200);
      const now = await read(cart.id);
      expect(now.items[0]).toMatchObject({ priceCents: 3500, lineTotalCents: 7000 });
      expect(now.totalCents).toBe(7000);
    });

    it('never sends a stock number or a SKU', async () => {
      const p = await product('Private');
      const cart = (await newCart(p.variants[0]?.id).expect(201)).body as Cart;
      expect(JSON.stringify(await read(cart.id))).not.toMatch(/stock|sku|version/i);
    });

    it('adding marks the cart as used now (for the cleanup job later); reading does not', async () => {
      const p = await product('Clock');
      const cart = (await newCart(p.variants[0]?.id).expect(201)).body as Cart;
      const updatedAt = () =>
        inStore(
          acme,
          async (tx) => (await tx.cart.findUniqueOrThrow({ where: { id: cart.id } })).updatedAt,
        );
      const created = await updatedAt();
      await read(cart.id);
      expect(await updatedAt()).toEqual(created);
      await addTo(cart.id, p.variants[0]?.id).expect(200);
      expect((await updatedAt()).getTime()).toBeGreaterThan(created.getTime());
    });
  });
});

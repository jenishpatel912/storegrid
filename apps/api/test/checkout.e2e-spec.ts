// Checkout: a cart becomes an order (Step 12, piece 12.1; R11). Against the real Postgres, through
// the real app, including requests at the same moment (no overselling, no double orders).
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import { OrderStockService } from '../src/modules/catalog/application/order-stock.service.js';
import type { FieldError } from '../src/common/field-errors.exception.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Product {
  id: string;
  version: number;
  variants: { id: string; stockQuantity: number }[];
}

interface Cart {
  id: string;
  totalCents: number;
}

interface Confirmation {
  orderNumber: number;
  status: string;
  email: string;
  shippingAddress: Record<string, unknown>;
  currency: string;
  items: {
    productTitle: string;
    variantTitle: string;
    unitPriceCents: number;
    quantity: number;
    lineTotalCents: number;
  }[];
  totalCents: number;
  createdAt: string;
}

const ADDRESS = {
  name: 'Sam Lee',
  line1: '1 Main St',
  city: 'Springfield',
  region: 'IL',
  postalCode: '62701',
  country: 'US',
};

describe('storefront: checkout (R11)', () => {
  let app: INestApplication<App>;
  let anaToken: string;
  let acme: string;
  let bolt: string;
  let skuCounter = 0;

  const http = () => request(app.getHttpServer());
  const carts = (store = 'acme-shop') => `/storefront/${store}/carts`;
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;
  const inStore = <T>(storeId: string, fn: (tx: TenantTx) => Promise<T>) =>
    app.get(StoreContext).run({ storeId }, () => app.get(TenantDb).run<T>(fn));

  /** "Pay". `body` overrides fields of a valid body; `key: null` sends no Idempotency-Key. */
  function pay(
    cart: Cart,
    options: { key?: string | null; body?: object; store?: string; cartId?: string } = {},
  ) {
    const req = http()
      .post(`${carts(options.store)}/${options.cartId ?? cart.id}/checkout`)
      .send({
        email: 'Sam@Example.com ',
        shippingAddress: ADDRESS,
        expectedTotalCents: cart.totalCents,
        ...options.body,
      });
    const key = options.key === undefined ? randomUUID() : options.key;
    return key === null ? req : req.set('Idempotency-Key', key);
  }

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

  const dashboard = (method: 'get' | 'post' | 'patch' | 'delete', path: string, body?: object) =>
    http()
      [method](`/stores/${acme}/products${path}`)
      .set('Authorization', `Bearer ${anaToken}`)
      .send(body);

  async function product(stock: number[] = [20], price = 1000, title?: string): Promise<Product> {
    const res = await dashboard('post', '', {
      title: title ?? `Product ${++skuCounter}`,
      status: 'active',
      variants: stock.map((stockQuantity, i) => ({
        title: `V${i}`,
        sku: `SKU-${++skuCounter}-${i}`,
        priceCents: price,
        stockQuantity,
      })),
    }).expect(201);
    return res.body as Product;
  }

  const stockOf = async (p: Product, index = 0) =>
    ((await dashboard('get', `/${p.id}`).expect(200)).body as Product).variants[index]
      ?.stockQuantity;

  /** A cart holding `quantity` of each listed variant. */
  async function cartWith(lines: { variantId?: string; quantity?: number }[]): Promise<Cart> {
    const [first, ...rest] = lines;
    let cart = (await http().post(carts()).send(first).expect(201)).body as Cart;
    for (const line of rest) {
      cart = (await http().post(`${carts()}/${cart.id}/items`).send(line).expect(200)).body as Cart;
    }
    return cart;
  }

  const orderCount = () => inStore(acme, (tx) => tx.order.count());
  /** The number the next order will get, without making one. */
  const nextNumber = () =>
    inStore(acme, async (tx) => {
      const rows = await tx.$queryRaw<{ n: number }[]>`
        SELECT next_order_number AS n FROM stores WHERE id = ${acme}::uuid`;
      return rows[0]?.n;
    });

  beforeAll(async () => {
    await resetTestDatabase();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useLogger(false);
    setUpApp(app);
    await app.init();
    const a = await signUp('acme');
    [anaToken, acme] = [a.token, a.storeId];
    bolt = (await signUp('bolt')).storeId;
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('a normal checkout', () => {
    it('makes order #1001, then #1002; copies titles and prices; takes stock; deletes the cart', async () => {
      const mug = await product([10], 1299, 'Blue Mug');
      const cap = await product([10], 500, 'Cap');
      const cart = await cartWith([
        { variantId: cap.variants[0]?.id, quantity: 1 },
        { variantId: mug.variants[0]?.id, quantity: 2 },
      ]);

      const res = await pay(cart).expect(201);
      const order = res.body as Confirmation;
      expect(order).toMatchObject({
        orderNumber: 1001,
        status: 'paid',
        email: 'sam@example.com',
        currency: 'USD',
        totalCents: 3098,
        // The cart's order: by product title.
        items: [
          {
            productTitle: 'Blue Mug',
            variantTitle: 'V0',
            unitPriceCents: 1299,
            quantity: 2,
            lineTotalCents: 2598,
          },
          { productTitle: 'Cap', unitPriceCents: 500, quantity: 1, lineTotalCents: 500 },
        ],
      });
      expect(res.headers['idempotent-replayed']).toBeUndefined();
      // Shoppers never see SKUs, stock or the cart id.
      expect(JSON.stringify(order)).not.toMatch(/sku|stock|cartId/i);

      expect(await stockOf(mug)).toBe(8);
      expect(await stockOf(cap)).toBe(9);
      expect(detail(await http().get(`${carts()}/${cart.id}`).expect(404))).toBe('Cart not found.');

      const next = await cartWith([{ variantId: cap.variants[0]?.id }]);
      expect(((await pay(next).expect(201)).body as Confirmation).orderNumber).toBe(1002);
    });

    it('the order keeps its price and title when the product changes later (R12)', async () => {
      const p = await product([5], 1000, 'Old title');
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      await pay(cart).expect(201);
      await dashboard('patch', `/${p.id}`, { version: 1, title: 'New title' }).expect(200);
      await dashboard('patch', `/${p.id}/variants/${p.variants[0]?.id}`, {
        version: 2,
        priceCents: 9999,
      }).expect(200);

      const item = await inStore(acme, (tx) =>
        tx.orderItem.findFirstOrThrow({ where: { variantId: p.variants[0]?.id } }),
      );
      expect(item).toMatchObject({ productTitle: 'Old title', unitPriceCents: 1000 });
      expect(item.sku).toMatch(/^SKU-/);
    });

    it('the address is cleaned: country upper-cased, a blank line2 is null', async () => {
      const p = await product();
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      const res = await pay(cart, {
        body: { shippingAddress: { ...ADDRESS, country: 'us', line2: '  ', region: undefined } },
      }).expect(201);
      expect((res.body as Confirmation).shippingAddress).toEqual({
        ...ADDRESS,
        country: 'US',
        line2: null,
        region: null,
      });
    });

    it('a product that was ordered cannot be deleted (Step 10 rule, with a real order)', async () => {
      const p = await product();
      await pay(await cartWith([{ variantId: p.variants[0]?.id }])).expect(201);
      const res = await dashboard('delete', `/${p.id}?version=1`).expect(409);
      expect(detail(res)).toBe('This product has orders. Archive the product instead.');
    });
  });

  describe('a request that does not match the rules → 400', () => {
    it.each([
      ['no Idempotency-Key', { key: null }, { in: 'header', field: 'Idempotency-Key' }],
      ['a key that is not a UUID', { key: 'abc' }, { in: 'header', field: 'Idempotency-Key' }],
      ['a bad email', { body: { email: 'not-an-email' } }, { in: 'body', field: 'email' }],
      [
        'a bad country',
        { body: { shippingAddress: { ...ADDRESS, country: 'USA' } } },
        { in: 'body', field: 'shippingAddress.country' },
      ],
      [
        'a missing city',
        { body: { shippingAddress: { ...ADDRESS, city: undefined } } },
        { in: 'body', field: 'shippingAddress.city' },
      ],
      ['no expected total', { body: { expectedTotalCents: undefined } }, { in: 'body' }],
    ])('%s', async (_, options, error) => {
      const p = await product();
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      const res = await pay(cart, options).expect(400);
      expect((res.body as { errors: FieldError[] }).errors).toEqual([
        expect.objectContaining(error),
      ]);
    });
  });

  describe('a cart that cannot be bought → 409, and nothing changes', () => {
    async function expectNothingChanged(cart: Cart, p: Product, stock: number, number?: number) {
      expect(await stockOf(p)).toBe(stock);
      await http().get(`${carts()}/${cart.id}`).expect(200);
      expect(await nextNumber()).toBe(number);
    }

    it('an empty cart', async () => {
      const p = await product();
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      await http().delete(`${carts()}/${cart.id}/items/${p.variants[0]?.id}`).expect(200);
      const number = await nextNumber();
      const res = await pay(cart, { body: { expectedTotalCents: 0 } }).expect(409);
      expect(detail(res)).toBe('Your cart is empty.');
      await expectNothingChanged(cart, p, 20, number);
    });

    it('the price changed since the shopper saw the cart', async () => {
      const p = await product([20], 1000);
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      await dashboard('patch', `/${p.id}/variants/${p.variants[0]?.id}`, {
        version: 1,
        priceCents: 1100,
      }).expect(200);
      const number = await nextNumber();
      const res = await pay(cart).expect(409); // still expects 1000
      expect(detail(res)).toBe('The total changed. Review your cart.');
      await expectNothingChanged(cart, p, 20, number);
    });

    it('a product was archived', async () => {
      const p = await product();
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      await dashboard('patch', `/${p.id}`, { version: 1, status: 'archived' }).expect(200);
      const number = await nextNumber();
      const res = await pay(cart).expect(409);
      expect(detail(res)).toBe('Some items in your cart changed. Review your cart.');
      await expectNothingChanged(cart, p, 20, number);
    });

    it('not enough stock any more; the other line keeps its stock too', async () => {
      const ok = await product([20]);
      const short = await product([5]);
      const cart = await cartWith([
        { variantId: ok.variants[0]?.id, quantity: 2 },
        { variantId: short.variants[0]?.id, quantity: 4 },
      ]);
      await dashboard('post', `/${short.id}/variants/${short.variants[0]?.id}/stock-adjustments`, {
        change: -2,
      }).expect(200);
      const number = await nextNumber();
      const res = await pay(cart).expect(409);
      expect(detail(res)).toBe('Some items in your cart changed. Review your cart.');
      await expectNothingChanged(cart, ok, 20, number);
      expect(await stockOf(short)).toBe(3);
    });

    it('an order above the limit', async () => {
      const p = await product([99], 100_000_000);
      const cart = await cartWith([{ variantId: p.variants[0]?.id, quantity: 11 }]);
      const res = await pay(cart).expect(409);
      expect(detail(res)).toBe('This order is too large.');
    });
  });

  describe('pay twice, get one order (idempotency)', () => {
    it('the same key and cart again → the same order, marked as replayed', async () => {
      const p = await product([20]);
      const cart = await cartWith([{ variantId: p.variants[0]?.id, quantity: 3 }]);
      const key = randomUUID();
      const first = (await pay(cart, { key }).expect(201)).body as Confirmation;
      const again = await pay(cart, { key }).expect(201);
      expect(again.headers['idempotent-replayed']).toBe('true');
      // Byte for byte, key order included: a replay is the same answer.
      expect(again.text).toBe(JSON.stringify(first));
      expect(await stockOf(p)).toBe(17); // taken once
    });

    it('the key of an order with another, existing cart → 422', async () => {
      const p = await product();
      const key = randomUUID();
      await pay(await cartWith([{ variantId: p.variants[0]?.id }]), { key }).expect(201);
      const other = await cartWith([{ variantId: p.variants[0]?.id }]);
      const res = await pay(other, { key }).expect(422);
      expect(detail(res)).toBe('This Idempotency-Key was already used for another order.');
      await http().get(`${carts()}/${other.id}`).expect(200);
    });

    it('the right key with a cart id that is not the order’s → 404', async () => {
      const p = await product();
      const key = randomUUID();
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      await pay(cart, { key }).expect(201);
      const res = await pay(cart, { key, cartId: randomUUID() }).expect(404);
      expect(detail(res)).toBe('Cart not found.');
    });

    it('5 × "Pay" at the same moment, same key and cart → 1 order, 5 identical answers', async () => {
      const p = await product([20]);
      const cart = await cartWith([{ variantId: p.variants[0]?.id, quantity: 2 }]);
      const key = randomUUID();
      const before = await orderCount();
      const answers = await Promise.all(Array.from({ length: 5 }, () => pay(cart, { key })));
      expect(answers.map((r) => r.status)).toEqual([201, 201, 201, 201, 201]);
      const numbers = new Set(answers.map((r) => (r.body as Confirmation).orderNumber));
      expect(numbers.size).toBe(1);
      expect(answers.filter((r) => r.headers['idempotent-replayed'] === 'true')).toHaveLength(4);
      expect(await orderCount()).toBe(before + 1);
      expect(await stockOf(p)).toBe(18);
    });
  });

  describe('at the same moment (N3)', () => {
    it('10 shoppers, 1 mug left → exactly 1 order, 9 × 409, stock 0', async () => {
      const p = await product([10]);
      const shoppers = [];
      for (let i = 0; i < 10; i++)
        shoppers.push(await cartWith([{ variantId: p.variants[0]?.id }]));
      await dashboard('post', `/${p.id}/variants/${p.variants[0]?.id}/stock-adjustments`, {
        change: -9,
      }).expect(200);

      const answers = await Promise.all(shoppers.map((cart) => pay(cart)));
      expect(answers.filter((r) => r.status === 201)).toHaveLength(1);
      expect(answers.filter((r) => r.status === 409)).toHaveLength(9);
      expect(await stockOf(p)).toBe(0);
    });

    it('mug + cap against cap + mug, many at once → no deadlock, every order made', async () => {
      const mug = await product([100]);
      const cap = await product([100]);
      const [m, c] = [mug.variants[0]?.id, cap.variants[0]?.id];
      const pairs = [];
      for (let i = 0; i < 10; i++) {
        const order = i % 2 === 0 ? [m, c] : [c, m];
        pairs.push(await cartWith(order.map((variantId) => ({ variantId }))));
      }
      const answers = await Promise.all(pairs.map((cart) => pay(cart)));
      expect(answers.map((r) => r.status)).toEqual(Array(10).fill(201));
      expect(await stockOf(mug)).toBe(90);
      expect(await stockOf(cap)).toBe(90);
    });

    it('20 checkouts in one store at once → 20 numbers in a row, no gaps, no repeats', async () => {
      const p = await product([100]);
      const shoppers = [];
      for (let i = 0; i < 20; i++)
        shoppers.push(await cartWith([{ variantId: p.variants[0]?.id }]));
      const first = (await nextNumber()) ?? 0;
      const answers = await Promise.all(shoppers.map((cart) => pay(cart)));
      expect(answers.map((r) => r.status)).toEqual(Array(20).fill(201));
      const numbers = answers
        .map((r) => (r.body as Confirmation).orderNumber)
        .sort((a, b) => a - b);
      expect(numbers).toEqual(Array.from({ length: 20 }, (_, i) => first + i));
    });
  });

  // The catalog's building block on its own: what checkout relies on when a race slips past step 4.
  describe('taking stock (OrderStockService)', () => {
    const take = (lines: { variantId?: string; quantity: number }[]) =>
      inStore(acme, (tx) =>
        app.get(OrderStockService).take(
          tx,
          acme,
          lines.map((l) => ({ variantId: l.variantId ?? '', quantity: l.quantity })),
        ),
      );

    it('refuses a product archived after the cart was read; its stock stays', async () => {
      const p = await product([5]);
      await dashboard('patch', `/${p.id}`, { version: 1, status: 'archived' }).expect(200);
      expect(await take([{ variantId: p.variants[0]?.id, quantity: 1 }])).toBe(p.variants[0]?.id);
      expect(await stockOf(p)).toBe(5);
    });

    it('locks rows in id order: mug + cap and cap + mug cannot deadlock', async () => {
      const a = await product([10]);
      const b = await product([10]);
      const [low, high] = [a.variants[0]?.id ?? '', b.variants[0]?.id ?? ''].sort();
      // A third transaction holds the row that sorts first. Without the id order, "high + low"
      // would take "high" now and then wait for "low", while "low + high" waits for "low" too and
      // then for "high": each would hold what the other needs (Postgres reports a deadlock).
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      let locked = () => {};
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      const blocker = inStore(acme, async (tx) => {
        await tx.$executeRaw`UPDATE product_variants SET updated_at = now() WHERE id = ${low}::uuid`;
        locked();
        await held;
      });
      await isLocked;
      const both = Promise.all([
        take([
          { variantId: low, quantity: 1 },
          { variantId: high, quantity: 1 },
        ]),
        take([
          { variantId: high, quantity: 1 },
          { variantId: low, quantity: 1 },
        ]),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 300)); // both are now waiting
      release();
      await blocker;
      expect(await both).toEqual([null, null]);
      expect(await stockOf(a)).toBe(8);
      expect(await stockOf(b)).toBe(8);
    });
  });

  describe('one store at a time (N1)', () => {
    it("acme's cart through bolt's address → 404, and the cart is still there", async () => {
      const p = await product();
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      const res = await pay(cart, { store: 'bolt-shop' }).expect(404);
      expect(detail(res)).toBe('Cart not found.');
      await http().get(`${carts()}/${cart.id}`).expect(200);
      expect(await inStore(bolt, (tx) => tx.order.count())).toBe(0);
    });

    it('an unknown store → 404', async () => {
      const p = await product();
      const cart = await cartWith([{ variantId: p.variants[0]?.id }]);
      expect(detail(await pay(cart, { store: 'nobody' }).expect(404))).toBe('Store not found.');
    });
  });
});

// Merchants see orders (Step 12, piece 12.2; R12). Against the real Postgres, through the real app.
import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { FieldError } from '../src/common/field-errors.exception.js';
import { OrderStockService } from '../src/modules/catalog/application/order-stock.service.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

interface Person {
  token: string;
  userId: string;
}

interface Summary {
  id: string;
  orderNumber: number;
  status: string;
  customerEmail: string;
  totalCents: number;
  currency: string;
  itemCount: number;
  createdAt: string;
}

interface Page {
  orders: Summary[];
  nextCursor: string | null;
}

interface Product {
  id: string;
  version: number;
  variants: { id: string }[];
}

const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';
const ADDRESS = {
  name: 'Sam Lee',
  line1: '1 Main St',
  city: 'Springfield',
  region: 'IL',
  postalCode: '62701',
  country: 'US',
};

describe('orders: merchants see them (R12)', () => {
  let app: INestApplication<App>;
  let ana: Person; // Owner of acme
  let sam: Person; // Staff at acme (orders:read by default)
  let rita: Person; // "Products only" at acme: products:read, no orders:read
  let olga: Person; // "Orders viewer" at acme: orders:read only
  let bob: Person; // Owner of bolt
  let acme: string;
  let bolt: string;

  const http = () => request(app.getHttpServer());
  const as = (person: Person) => ({
    get: (path: string) => http().get(path).set('Authorization', `Bearer ${person.token}`),
    post: (path: string, body: object) =>
      http().post(path).set('Authorization', `Bearer ${person.token}`).send(body),
    patch: (path: string, body: object) =>
      http().patch(path).set('Authorization', `Bearer ${person.token}`).send(body),
  });
  const orders = (storeId: string, query = '') => `/stores/${storeId}/orders${query}`;
  const detail = (res: request.Response) => (res.body as ProblemDetails).detail;
  const errorsOf = (res: request.Response) => (res.body as { errors: FieldError[] }).errors;
  const inStore = <T>(storeId: string, fn: (tx: TenantTx) => Promise<T>) =>
    app.get(StoreContext).run({ storeId }, () => app.get(TenantDb).run<T>(fn));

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

  /** A real checkout in acme: a cart with these lines, then "Pay". */
  async function buy(lines: { variantId: string; quantity: number }[], email = 'sam@example.com') {
    const [first, ...rest] = lines;
    const carts = '/storefront/ana-shop/carts';
    let cart = (await http().post(carts).send(first).expect(201)).body as {
      id: string;
      totalCents: number;
    };
    for (const line of rest) {
      cart = (await http().post(`${carts}/${cart.id}/items`).send(line).expect(200))
        .body as typeof cart;
    }
    const res = await http()
      .post(`${carts}/${cart.id}/checkout`)
      .set('Idempotency-Key', randomUUID())
      .send({ email, shippingAddress: ADDRESS, expectedTotalCents: cart.totalCents })
      .expect(201);
    return res.body as { orderNumber: number };
  }

  /** The id of acme's order with this number (the confirmation shows no id). */
  const idOf = (orderNumber: number) =>
    inStore(acme, async (tx) => (await tx.order.findFirstOrThrow({ where: { orderNumber } })).id);

  /** Orders written straight to the table: no lines, so paging tests stay fast. */
  const bulkOrders = (storeId: string, from: number, count: number, status = 'paid' as const) =>
    inStore(storeId, (tx) =>
      tx.order.createMany({
        data: Array.from({ length: count }, (_, i) => ({
          storeId,
          orderNumber: from + i,
          status,
          customerEmail: `bulk${from + i}@example.com`,
          shippingAddress: ADDRESS,
          currency: 'USD',
          totalCents: 100,
          idempotencyKey: randomUUID(),
          cartId: randomUUID(),
        })),
      }),
    );
  const clearOrders = (storeId: string) =>
    inStore(storeId, async (tx) => {
      await tx.orderItem.deleteMany({});
      await tx.order.deleteMany({});
    });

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
    [sam, rita, olga] = await Promise.all([merchant('sam'), merchant('rita'), merchant('olga')]);
    await inStore(acme, async (tx) => {
      const staff = await tx.role.findFirstOrThrow({ where: { name: 'Staff' } });
      const productsOnly = await tx.role.create({ data: { storeId: acme, name: 'Products only' } });
      const ordersViewer = await tx.role.create({ data: { storeId: acme, name: 'Orders viewer' } });
      await tx.rolePermission.createMany({
        data: [
          { storeId: acme, roleId: productsOnly.id, permissionKey: 'products:read' },
          { storeId: acme, roleId: ordersViewer.id, permissionKey: 'orders:read' },
        ],
      });
      await tx.membership.createMany({
        data: [
          { storeId: acme, userId: sam.userId, roleId: staff.id },
          { storeId: acme, userId: rita.userId, roleId: productsOnly.id },
          { storeId: acme, userId: olga.userId, roleId: ordersViewer.id },
        ],
      });
    });
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('real orders: list and detail', () => {
    let mug: Product;
    let cap: Product;
    let first: string; // #1001: 2 mugs + 1 cap
    let second: string; // #1002: 1 cap

    beforeAll(async () => {
      const make = async (title: string, sku: string, priceCents: number) =>
        (
          await as(ana)
            .post(`/stores/${acme}/products`, {
              title,
              status: 'active',
              variants: [{ title: 'Default', sku, priceCents, stockQuantity: 50 }],
            })
            .expect(201)
        ).body as Product;
      mug = await make('Blue Mug', 'MUG-1', 1299);
      cap = await make('Red Cap', 'CAP-1', 500);
      const v = (p: Product) => p.variants[0]?.id ?? '';
      await buy(
        [
          { variantId: v(mug), quantity: 2 },
          { variantId: v(cap), quantity: 1 },
        ],
        'first@example.com',
      );
      await buy([{ variantId: v(cap), quantity: 1 }], 'second@example.com');
      [first, second] = await Promise.all([idOf(1001), idOf(1002)]);
    });
    afterAll(() => clearOrders(acme));

    it('lists newest first, with exactly the summary fields; units are counted, not lines', async () => {
      const res = await as(ana).get(orders(acme)).expect(200);
      const page = res.body as Page;
      expect(page.nextCursor).toBeNull();
      expect(page.orders.map((o) => o.orderNumber)).toEqual([1002, 1001]);
      expect(page.orders[1]).toStrictEqual({
        id: first,
        orderNumber: 1001,
        status: 'paid',
        customerEmail: 'first@example.com',
        totalCents: 2 * 1299 + 500,
        currency: 'USD',
        itemCount: 3,
        createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/) as string,
      });
      expect(page.orders[0]).toMatchObject({ id: second, itemCount: 1, totalCents: 500 });
    });

    it('shows one order with its lines, SKU, variant id and address in field order', async () => {
      const res = await as(ana)
        .get(orders(acme, `/${first}`))
        .expect(200);
      expect(res.body).toStrictEqual({
        id: first,
        orderNumber: 1001,
        status: 'paid',
        customerEmail: 'first@example.com',
        shippingAddress: { ...ADDRESS, line2: null },
        currency: 'USD',
        // Sorted by product title at checkout: Blue Mug before Red Cap.
        items: [
          {
            variantId: mug.variants[0]?.id,
            productTitle: 'Blue Mug',
            variantTitle: 'Default',
            sku: 'MUG-1',
            unitPriceCents: 1299,
            quantity: 2,
            lineTotalCents: 2598,
          },
          {
            variantId: cap.variants[0]?.id,
            productTitle: 'Red Cap',
            variantTitle: 'Default',
            sku: 'CAP-1',
            unitPriceCents: 500,
            quantity: 1,
            lineTotalCents: 500,
          },
        ],
        totalCents: 3098,
        createdAt: expect.any(String) as string,
        updatedAt: expect.any(String) as string,
      });
      // jsonb stores keys in its own order; the answer keeps the address's field order.
      const address = (res.body as { shippingAddress: object }).shippingAddress;
      expect(Object.keys(address)).toEqual([
        'name',
        'line1',
        'line2',
        'city',
        'region',
        'postalCode',
        'country',
      ]);
    });

    it('a past order keeps its old title, price and SKU after the product changes', async () => {
      const updated = await as(ana)
        .patch(`/stores/${acme}/products/${mug.id}`, { version: mug.version, title: 'Green Mug' })
        .expect(200);
      const version = (updated.body as Product).version;
      await as(ana)
        .patch(`/stores/${acme}/products/${mug.id}/variants/${mug.variants[0]?.id}`, {
          version,
          priceCents: 9999,
          sku: 'MUG-NEW',
        })
        .expect(200);

      const res = await as(ana)
        .get(orders(acme, `/${first}`))
        .expect(200);
      expect((res.body as { items: object[] }).items[0]).toMatchObject({
        productTitle: 'Blue Mug',
        sku: 'MUG-1',
        unitPriceCents: 1299,
      });
    });

    it('Staff and a member with only orders:read may read', async () => {
      await as(sam).get(orders(acme)).expect(200);
      await as(olga).get(orders(acme)).expect(200);
      await as(olga)
        .get(orders(acme, `/${first}`))
        .expect(200);
    });

    it('orders:read is needed: a products-only member gets 403, another store 403', async () => {
      await as(rita).get(orders(acme)).expect(403);
      await as(rita)
        .get(orders(acme, `/${first}`))
        .expect(403);
      await as(bob).get(orders(acme)).expect(403);
      await as(bob)
        .get(orders(acme, `/${first}`))
        .expect(403);
    });

    it('needs sign-in', async () => {
      await http().get(orders(acme)).expect(401);
      await http()
        .get(orders(acme, `/${first}`))
        .expect(401);
    });

    it("another store's order is 404, the same as an unknown one", async () => {
      const unknown = await as(ana)
        .get(orders(acme, `/${NOBODY}`))
        .expect(404);
      expect(detail(unknown)).toBe('Order not found.');
      // Bob asks in his own store for acme's order id.
      const other = await as(bob)
        .get(orders(bolt, `/${first}`))
        .expect(404);
      expect(detail(other)).toBe('Order not found.');
      const page = (await as(bob).get(orders(bolt)).expect(200)).body as Page;
      expect(page.orders).toEqual([]);
    });
  });

  describe('paging and the status filter', () => {
    afterEach(() => clearOrders(acme));

    it('50 per page, newest first; nextCursor leads to the rest, with no gap and no repeat', async () => {
      await bulkOrders(acme, 1001, 120);
      const one = (await as(ana).get(orders(acme)).expect(200)).body as Page;
      expect(one.orders).toHaveLength(50);
      expect(one.orders[0]?.orderNumber).toBe(1120);
      expect(one.nextCursor).toBe(one.orders.at(-1)?.id);

      const two = (
        await as(ana)
          .get(orders(acme, `?after=${one.nextCursor}`))
          .expect(200)
      ).body as Page;
      const three = (
        await as(ana)
          .get(orders(acme, `?after=${two.nextCursor}`))
          .expect(200)
      ).body as Page;
      expect(three.orders).toHaveLength(20);
      expect(three.nextCursor).toBeNull();

      const numbers = [...one.orders, ...two.orders, ...three.orders].map((o) => o.orderNumber);
      expect(numbers).toEqual(Array.from({ length: 120 }, (_, i) => 1120 - i));
    });

    it('exactly 50 orders: one page, nextCursor null (the extra row is not there)', async () => {
      await bulkOrders(acme, 1001, 50);
      const page = (await as(ana).get(orders(acme)).expect(200)).body as Page;
      expect(page.orders).toHaveLength(50);
      expect(page.nextCursor).toBeNull();
    });

    it('?status= shows only that status, and pages within it', async () => {
      await bulkOrders(acme, 1001, 60);
      await bulkOrders(acme, 2001, 3);
      await inStore(acme, (tx) =>
        tx.order.updateMany({ where: { orderNumber: { gte: 2001 } }, data: { status: 'shipped' } }),
      );

      const shipped = (await as(ana).get(orders(acme, '?status=shipped')).expect(200)).body as Page;
      expect(shipped.orders.map((o) => o.orderNumber)).toEqual([2003, 2002, 2001]);
      expect(shipped.nextCursor).toBeNull();

      const paid = (await as(ana).get(orders(acme, '?status=paid')).expect(200)).body as Page;
      expect(paid.orders).toHaveLength(50);
      expect(paid.orders.every((o) => o.status === 'paid')).toBe(true);
      const rest = (
        await as(ana)
          .get(orders(acme, `?status=paid&after=${paid.nextCursor}`))
          .expect(200)
      ).body as Page;
      expect(rest.orders).toHaveLength(10);
      expect(rest.nextCursor).toBeNull();

      const none = (await as(ana).get(orders(acme, '?status=delivered')).expect(200)).body as Page;
      expect(none).toEqual({ orders: [], nextCursor: null });
    });

    it('each store sees only its own orders', async () => {
      await bulkOrders(acme, 1001, 3);
      await bulkOrders(bolt, 1001, 2);
      const mine = (await as(bob).get(orders(bolt)).expect(200)).body as Page;
      expect(mine.orders.map((o) => o.customerEmail)).toEqual([
        'bulk1002@example.com',
        'bulk1001@example.com',
      ]);
      const acmeIds = await inStore(acme, async (tx) =>
        (await tx.order.findMany({ select: { id: true } })).map((o) => o.id),
      );
      expect(mine.orders.some((o) => acmeIds.includes(o.id))).toBe(false);
      await clearOrders(bolt);
    });
  });

  describe('bad requests: 400', () => {
    it('an unknown status, a cursor that is not a UUID, an unknown query field', async () => {
      const status = await as(ana).get(orders(acme, '?status=lost')).expect(400);
      expect(errorsOf(status)).toEqual([expect.objectContaining({ in: 'query', field: 'status' })]);
      const after = await as(ana).get(orders(acme, '?after=1001')).expect(400);
      expect(errorsOf(after)).toEqual([expect.objectContaining({ in: 'query', field: 'after' })]);
      await as(ana).get(orders(acme, '?page=2')).expect(400);
    });

    it('an order id that is not a UUID', async () => {
      const res = await as(ana).get(orders(acme, '/1001')).expect(400);
      expect(errorsOf(res)).toEqual([expect.objectContaining({ in: 'param', field: 'orderId' })]);
    });
  });

  describe('PATCH /stores/{storeId}/orders/{orderId}: change status (R13)', () => {
    let mug: Product;
    let cap: Product;
    const v = (p: Product) => p.variants[0]?.id ?? '';

    const setStatus = (orderId: string, status: string, who: Person = ana) =>
      as(who).patch(orders(acme, `/${orderId}`), { status });
    const stockOf = (variantId: string) =>
      inStore(
        acme,
        async (tx) =>
          (await tx.productVariant.findUniqueOrThrow({ where: { id: variantId } })).stockQuantity,
      );
    const statusOf = (orderId: string) =>
      inStore(
        acme,
        async (tx) => (await tx.order.findUniqueOrThrow({ where: { id: orderId } })).status,
      );
    /** A real order of 2 mugs and 1 cap; its id. */
    const order = async () =>
      idOf(
        (
          await buy([
            { variantId: v(mug), quantity: 2 },
            { variantId: v(cap), quantity: 1 },
          ])
        ).orderNumber,
      );

    beforeAll(async () => {
      const make = async (title: string, sku: string) =>
        (
          await as(ana)
            .post(`/stores/${acme}/products`, {
              title,
              status: 'active',
              variants: [{ title: 'Default', sku, priceCents: 1000, stockQuantity: 1000 }],
            })
            .expect(201)
        ).body as Product;
      mug = await make('Status Mug', 'S-MUG');
      cap = await make('Status Cap', 'S-CAP');
    });
    afterAll(() => clearOrders(acme));

    it('paid → shipped → delivered: 200 with the order; updatedAt moves; stock stays taken', async () => {
      const id = await order();
      const before = await stockOf(v(mug));
      const paid = (
        await as(ana)
          .get(orders(acme, `/${id}`))
          .expect(200)
      ).body as {
        updatedAt: string;
      };

      const shipped = await setStatus(id, 'shipped').expect(200);
      expect(shipped.body).toMatchObject({ id, status: 'shipped' });
      const shippedAt = (shipped.body as { updatedAt: string }).updatedAt;
      expect(Date.parse(shippedAt)).toBeGreaterThan(Date.parse(paid.updatedAt));

      const delivered = await setStatus(id, 'delivered').expect(200);
      expect(delivered.body).toMatchObject({ id, status: 'delivered' });
      expect(await stockOf(v(mug))).toBe(before);
    });

    it('refused moves → 409 with the reason, and nothing changes', async () => {
      const paid = await order();
      const res = await setStatus(paid, 'delivered').expect(409);
      expect(detail(res)).toBe('A paid order cannot become delivered.');

      const shipped = await order();
      await setStatus(shipped, 'shipped').expect(200);
      const mugs = await stockOf(v(mug));
      expect(detail(await setStatus(shipped, 'cancelled').expect(409))).toBe(
        'A shipped order cannot become cancelled.',
      );
      expect(detail(await setStatus(shipped, 'paid').expect(409))).toBe(
        'A shipped order cannot become paid.',
      );
      expect(await statusOf(shipped)).toBe('shipped');
      expect(await stockOf(v(mug))).toBe(mugs);

      await setStatus(shipped, 'delivered').expect(200);
      expect(detail(await setStatus(shipped, 'paid').expect(409))).toBe(
        'A delivered order cannot become paid.',
      );

      const cancelled = await order();
      await setStatus(cancelled, 'cancelled').expect(200);
      expect(detail(await setStatus(cancelled, 'shipped').expect(409))).toBe(
        'A cancelled order cannot become shipped.',
      );
    });

    it('the status it already has → 200, nothing changes (not even updatedAt)', async () => {
      const id = await order();
      const first = (await setStatus(id, 'shipped').expect(200)).body as { updatedAt: string };
      const again = (await setStatus(id, 'shipped').expect(200)).body as { updatedAt: string };
      expect(again).toEqual(first);
    });

    it('cancel puts every line back; cancelling again puts nothing back', async () => {
      const [mugs, caps] = [await stockOf(v(mug)), await stockOf(v(cap))];
      const id = await order();
      expect([await stockOf(v(mug)), await stockOf(v(cap))]).toEqual([mugs - 2, caps - 1]);

      const res = await setStatus(id, 'cancelled').expect(200);
      expect(res.body).toMatchObject({ id, status: 'cancelled' });
      expect([await stockOf(v(mug)), await stockOf(v(cap))]).toEqual([mugs, caps]);

      await setStatus(id, 'cancelled').expect(200);
      expect([await stockOf(v(mug)), await stockOf(v(cap))]).toEqual([mugs, caps]);
    });

    it('cancel puts stock back even above the 1,000,000 cap, and for an archived product', async () => {
      const id = await order();
      await inStore(acme, async (tx) => {
        await tx.productVariant.update({
          where: { id: v(mug) },
          data: { stockQuantity: 1_000_000 },
        });
        await tx.product.update({ where: { id: cap.id }, data: { status: 'archived' } });
      });
      const caps = await stockOf(v(cap));
      await setStatus(id, 'cancelled').expect(200);
      expect(await stockOf(v(mug))).toBe(1_000_002);
      expect(await stockOf(v(cap))).toBe(caps + 1);
      await inStore(acme, async (tx) => {
        await tx.productVariant.update({ where: { id: v(mug) }, data: { stockQuantity: 1000 } });
        await tx.product.update({ where: { id: cap.id }, data: { status: 'active' } });
      });
    });

    it('race: 5 cancels at once → all 200, the stock comes back exactly once', async () => {
      for (let round = 0; round < 5; round++) {
        const id = await order();
        const mugs = await stockOf(v(mug));
        const answers = await Promise.all(
          Array.from({ length: 5 }, () => setStatus(id, 'cancelled')),
        );
        expect(answers.map((a) => a.status)).toEqual([200, 200, 200, 200, 200]);
        expect(await stockOf(v(mug))).toBe(mugs + 2);
      }
    });

    it('race: ship and cancel at once → exactly one wins, the other gets 409', async () => {
      for (let round = 0; round < 10; round++) {
        const id = await order();
        const mugs = await stockOf(v(mug));
        const [ship, cancel] = await Promise.all([
          setStatus(id, 'shipped'),
          setStatus(id, 'cancelled'),
        ]);
        expect([ship.status, cancel.status].sort()).toEqual([200, 409]);
        const winner = ship.status === 200 ? 'shipped' : 'cancelled';
        expect(await statusOf(id)).toBe(winner);
        expect(await stockOf(v(mug))).toBe(winner === 'cancelled' ? mugs + 2 : mugs);
      }
    });

    it('race: cancels and checkouts of the same variants at once → no deadlock, no lost stock', async () => {
      const ids = await Promise.all([order(), order(), order()]);
      const [mugs, caps] = [await stockOf(v(mug)), await stockOf(v(cap))];
      // Each new order takes cap before mug in its cart; the cancels give mug and cap back.
      const answers = await Promise.all([
        ...ids.map((id) => setStatus(id, 'cancelled')),
        ...ids.map(() =>
          buy([
            { variantId: v(cap), quantity: 1 },
            { variantId: v(mug), quantity: 2 },
          ]),
        ),
      ]);
      expect(answers).toHaveLength(6);
      // 3 cancelled (+3 sets back), 3 new (−3 sets): the same stock as before.
      expect([await stockOf(v(mug)), await stockOf(v(cap))]).toEqual([mugs, caps]);
    });

    it('putBack locks rows in id order: two opposite cancels cannot deadlock', async () => {
      // A third transaction holds "low", so both cancels start waiting. Without sorting, the one
      // listed high → low takes "high" first; once "low" is released, the other takes "low" and
      // waits for "high": each holds what the other needs (Postgres reports a deadlock). Sorted,
      // both wait for "low" while holding nothing, and one simply goes after the other.
      const [low, high] = [v(mug), v(cap)].sort();
      const putBack = (lines: { variantId: string; quantity: number }[]) =>
        inStore(acme, (tx) => app.get(OrderStockService).putBack(tx, acme, lines));
      const [lows, highs] = [await stockOf(low ?? ''), await stockOf(high ?? '')];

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
        putBack([
          { variantId: low ?? '', quantity: 1 },
          { variantId: high ?? '', quantity: 1 },
        ]),
        putBack([
          { variantId: high ?? '', quantity: 1 },
          { variantId: low ?? '', quantity: 1 },
        ]),
      ]);
      await new Promise((resolve) => setTimeout(resolve, 300)); // both are now waiting
      release();
      await blocker;
      await both;
      expect([await stockOf(low ?? ''), await stockOf(high ?? '')]).toEqual([lows + 2, highs + 2]);
    });

    it('orders:write is needed: read-only members 403, another store 403, no sign-in 401', async () => {
      const id = await order();
      await setStatus(id, 'shipped', olga).expect(403);
      await setStatus(id, 'shipped', rita).expect(403);
      await setStatus(id, 'shipped', bob).expect(403);
      await http()
        .patch(orders(acme, `/${id}`))
        .send({ status: 'shipped' })
        .expect(401);
      expect(await statusOf(id)).toBe('paid');
      await setStatus(id, 'shipped', sam).expect(200);
    });

    it("an unknown order or another store's → 404; nothing changes", async () => {
      const id = await order();
      expect(detail(await setStatus(NOBODY, 'shipped').expect(404))).toBe('Order not found.');
      const other = await as(bob)
        .patch(orders(bolt, `/${id}`), { status: 'cancelled' })
        .expect(404);
      expect(detail(other)).toBe('Order not found.');
      expect(await statusOf(id)).toBe('paid');
    });

    it('bad bodies → 400', async () => {
      const id = await order();
      const bad = await setStatus(id, 'lost').expect(400);
      expect(errorsOf(bad)).toEqual([expect.objectContaining({ in: 'body', field: 'status' })]);
      await as(ana)
        .patch(orders(acme, `/${id}`), {})
        .expect(400);
      await as(ana)
        .patch(orders(acme, `/${id}`), { status: 'shipped', note: 'x' })
        .expect(400);
      await setStatus('1001', 'shipped').expect(400);
      expect(await statusOf(id)).toBe('paid');
    });
  });
});

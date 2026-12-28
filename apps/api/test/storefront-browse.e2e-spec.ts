// The storefront: shoppers browse a store's active products (Step 11, piece 11.1; R9).
// Against the real Postgres, through the real app. No sign-in anywhere in this file.
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types.js';
import { AppModule } from '../src/app.module.js';
import { setUpApp } from '../src/app.setup.js';
import type { ProblemDetails } from '../src/common/problem-details.filter.js';
import { resetTestDatabase } from './helpers/database.js';

interface Card {
  id: string;
  title: string;
  slug: string;
  minPriceCents: number;
  maxPriceCents: number;
  available: boolean;
}

interface Page {
  products: Card[];
  nextCursor: string | null;
}

interface ProductPage {
  title: string;
  description: string | null;
  variants: { id: string; title: string; priceCents: number; available: boolean }[];
}

interface Variant {
  title: string;
  priceCents: number;
  stockQuantity: number;
}

describe('storefront: browsing a store (R9)', () => {
  let app: INestApplication<App>;
  let anaToken: string;
  let bobToken: string;
  let acme: string;
  let bolt: string;
  let skuCounter = 0;

  const http = () => request(app.getHttpServer());
  const shop = (path = '') => http().get(`/storefront/acme-shop${path}`);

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

  /** Made the merchant's way, through the dashboard API. */
  async function product(
    title: string,
    status: 'draft' | 'active' | 'archived',
    variants: Variant[] = [{ title: 'Default', priceCents: 1000, stockQuantity: 5 }],
    who: 'acme' | 'bolt' = 'acme',
  ): Promise<string> {
    const res = await http()
      .post(`/stores/${who === 'acme' ? acme : bolt}/products`)
      .set('Authorization', `Bearer ${who === 'acme' ? anaToken : bobToken}`)
      .send({
        title,
        status,
        variants: variants.map((v) => ({ ...v, sku: `SKU-${++skuCounter}` })),
      })
      .expect(201);
    return (res.body as { id: string }).id;
  }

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

    // Oldest first, so the newest-first list reads bottom to top.
    await product('Blue Mug', 'active');
    await product('Secret Draft', 'draft');
    await product('Old Archived', 'archived');
    await product('T-Shirt', 'active', [
      { title: 'Small', priceCents: 1500, stockQuantity: 0 },
      { title: 'Large', priceCents: 1700, stockQuantity: 3 },
    ]);
    await product('Sold Out Lamp', 'active', [
      { title: 'Default', priceCents: 4000, stockQuantity: 0 },
    ]);
    await product('Bolt Only', 'active', undefined, 'bolt');
  });
  afterAll(async () => {
    await app.close();
    await resetTestDatabase();
  });

  describe('GET /storefront/{storeSlug}', () => {
    it("the store's name, URL name and currency; nothing else", async () => {
      const res = await shop().expect(200);
      expect(res.body).toEqual({ name: 'acme shop', slug: 'acme-shop', currency: 'EUR' });
    });

    it('an unknown store, or one that could not exist → 404 "Store not found."', async () => {
      const res = await http().get('/storefront/nobody-shop').expect(404);
      expect((res.body as ProblemDetails).detail).toBe('Store not found.');
      await http().get('/storefront/not%20a%20slug!').expect(404);
      await http().get('/storefront/nobody-shop/products').expect(404);
    });

    it('the URL name is not case-sensitive', async () => {
      await http().get('/storefront/ACME-Shop').expect(200);
    });
  });

  describe('GET /storefront/{storeSlug}/products', () => {
    it('only active products, newest first; a card says "available" but never how many', async () => {
      const page = (await shop('/products').expect(200)).body as Page;
      expect(page.products.map((p) => [p.title, p.available])).toEqual([
        ['Sold Out Lamp', false],
        ['T-Shirt', true],
        ['Blue Mug', true],
      ]);
      expect(page.products[1]).toMatchObject({ minPriceCents: 1500, maxPriceCents: 1700 });
      expect(Object.keys(page.products[1] ?? {}).sort()).toEqual([
        'available',
        'id',
        'maxPriceCents',
        'minPriceCents',
        'slug',
        'title',
      ]);
      expect(page.nextCursor).toBeNull();
    });

    it('each store shows its own products only', async () => {
      const bolts = (await http().get('/storefront/bolt-shop/products').expect(200)).body as Page;
      expect(bolts.products.map((p) => p.title)).toEqual(['Bolt Only']);
    });

    it('pages of 24: every active product exactly once', async () => {
      for (let i = 0; i < 25; i++) await product(`Bulk ${i}`, 'active');
      for (let i = 0; i < 3; i++) await product(`Bulk draft ${i}`, 'draft');
      const first = (await shop('/products').expect(200)).body as Page;
      expect(first.products).toHaveLength(24);
      expect(first.products[0]?.title).toBe('Bulk 24');
      const second = (await shop(`/products?after=${first.nextCursor}`).expect(200)).body as Page;
      expect(second.nextCursor).toBeNull();
      const titles = [...first.products, ...second.products].map((p) => p.title);
      expect(titles).toHaveLength(25 + 3);
      expect(new Set(titles).size).toBe(titles.length);
      expect(titles.some((t) => t.includes('draft'))).toBe(false);
      await shop('/products?after=not-a-uuid').expect(400);
      await shop('/products?status=draft').expect(400);
    });
  });

  describe('GET /storefront/{storeSlug}/products/{productSlug}', () => {
    it('opens an active product by its URL name: variants with price and "available", no SKU or stock', async () => {
      const res = await shop('/products/t-shirt').expect(200);
      const page = res.body as ProductPage;
      expect(page).toMatchObject({ title: 'T-Shirt', description: null });
      expect(page.variants.map((v) => [v.title, v.priceCents, v.available])).toEqual([
        ['Small', 1500, false],
        ['Large', 1700, true],
      ]);
      expect(JSON.stringify(res.body)).not.toMatch(/sku|stock|version|status/i);
    });

    it('a draft, an archived or an unknown product → 404 "Product not found."', async () => {
      for (const slug of ['secret-draft', 'old-archived', 'no-such-thing']) {
        const res = await shop(`/products/${slug}`).expect(404);
        expect((res.body as ProblemDetails).detail).toBe('Product not found.');
      }
    });

    it("another store's product through this store's address → 404", async () => {
      await shop('/products/bolt-only').expect(404);
      await http().get('/storefront/bolt-shop/products/bolt-only').expect(200);
    });

    it('archiving hides it at once; making it active again shows it', async () => {
      const id = await product('Seasonal', 'active');
      await shop('/products/seasonal').expect(200);
      const auth = { Authorization: `Bearer ${anaToken}` };
      await http()
        .patch(`/stores/${acme}/products/${id}`)
        .set(auth)
        .send({ version: 1, status: 'archived' })
        .expect(200);
      await shop('/products/seasonal').expect(404);
      await http()
        .patch(`/stores/${acme}/products/${id}`)
        .set(auth)
        .send({ version: 2, status: 'active' })
        .expect(200);
      await shop('/products/seasonal').expect(200);
    });
  });
});

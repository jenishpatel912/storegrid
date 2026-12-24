// Editing products without overwriting each other (Step 10, piece 10.2; R5, R6, R8).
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

interface Variant {
  id: string;
  title: string;
  sku: string;
  priceCents: number;
  stockQuantity: number;
}

interface Product {
  id: string;
  title: string;
  slug: string;
  description: string | null;
  status: string;
  version: number;
  variants: Variant[];
}

const NOBODY = '01a2a2fc-7b90-7ef4-b288-e8afef5f1f58';
const STALE = 'This product was changed by someone else. Reload it to see the changes.';

describe('editing products without overwriting each other (R8)', () => {
  let app: INestApplication<App>;
  let ana: Person; // Owner of acme
  let sam: Person; // Staff at acme
  let rita: Person; // products:read only
  let bob: Person; // Owner of bolt
  let acme: string;
  let bolt: string;
  let skuCounter = 0;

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

  /** A fresh product at version 1, with `variants` variants. */
  async function newProduct(title: string, variants = 1, storeId = acme): Promise<Product> {
    const res = await as(storeId === acme ? ana : bob)
      .post(`/stores/${storeId}/products`, {
        title,
        variants: Array.from({ length: variants }, (_, i) => ({
          title: `V${i}`,
          sku: `SKU-${++skuCounter}`,
          priceCents: 1000 + i,
          stockQuantity: 5,
        })),
      })
      .expect(201);
    return res.body as Product;
  }

  const load = async (id: string) =>
    (await as(ana).get(productPath(id)).expect(200)).body as Product;
  const errorsOf = (res: request.Response) => (res.body as { errors?: FieldError[] }).errors;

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

  describe('PATCH /stores/{storeId}/products/{productId}', () => {
    it('saves from the current version → 200, version + 1; reading does not move it', async () => {
      const p = await newProduct('Mug');
      const res = await as(sam)
        .patch(productPath(p.id), { version: 1, title: 'Big Mug', status: 'active' })
        .expect(200);
      expect(res.body).toMatchObject({ title: 'Big Mug', status: 'active', version: 2 });
      expect((await load(p.id)).version).toBe(2);
    });

    it('a save from an older version → 409 with the version it is at now; nothing changes', async () => {
      const p = await newProduct('Cup');
      await as(ana).patch(productPath(p.id), { version: 1, title: 'Ana was first' }).expect(200);
      const res = await as(sam)
        .patch(productPath(p.id), { version: 1, description: 'Sam was second' })
        .expect(409);
      expect((res.body as ProblemDetails).detail).toBe(STALE);
      expect(errorsOf(res)).toEqual([
        { in: 'body', field: 'version', message: 'The product is now at version 2.' },
      ]);
      expect(await load(p.id)).toMatchObject({
        title: 'Ana was first',
        description: null,
        version: 2,
      });
    });

    it('two saves from the same version at the same moment: one wins whole, one gets 409', async () => {
      const p = await newProduct('Race');
      for (let version = 1; version <= 5; version++) {
        const results = await Promise.all([
          as(ana).patch(productPath(p.id), {
            version,
            title: `Ana ${version}`,
            description: 'by Ana',
          }),
          as(sam).patch(productPath(p.id), {
            version,
            title: `Sam ${version}`,
            description: 'by Sam',
          }),
        ]);
        expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
        const now = await load(p.id);
        expect(now.version).toBe(version + 1);
        // Never Ana's title with Sam's description: the winner's change is kept whole.
        expect(now.description).toBe(now.title.startsWith('Ana') ? 'by Ana' : 'by Sam');
      }
    });

    it('a URL name already in use → 409 on slug, and the version stays', async () => {
      const taken = await newProduct('Taken Name');
      const p = await newProduct('Other');
      const res = await as(ana)
        .patch(productPath(p.id), { version: 1, slug: taken.slug })
        .expect(409);
      expect(errorsOf(res)?.map((e) => e.field)).toEqual(['slug']);
      expect((await load(p.id)).version).toBe(1);
    });

    it('description can be cleared with null', async () => {
      const p = await newProduct('Plate');
      await as(ana).patch(productPath(p.id), { version: 1, description: 'Round' }).expect(200);
      const res = await as(ana)
        .patch(productPath(p.id), { version: 2, description: null })
        .expect(200);
      expect((res.body as Product).description).toBeNull();
    });

    it.each([
      ['only a version', { version: 1 }],
      ['no version', { title: 'X' }],
      ['version 0', { version: 0, title: 'X' }],
      ['a version that is not a number', { version: '1', title: 'X' }],
      ['an unknown field', { version: 1, title: 'X', storeId: NOBODY }],
      ['an unknown status', { version: 1, status: 'gone' }],
    ])('%s → 400', async (_, body) => {
      const p = await newProduct(`Bad ${skuCounter}`);
      await as(ana).patch(productPath(p.id), body).expect(400);
    });

    it("unknown → 404; another store's product → 404; a viewer → 403", async () => {
      await as(ana).patch(productPath(NOBODY), { version: 1, title: 'X' }).expect(404);
      const boltProduct = await newProduct('Bolt thing', 1, bolt);
      await as(ana).patch(productPath(boltProduct.id), { version: 1, title: 'Mine' }).expect(404);
      const p = await newProduct('Viewed');
      await as(rita).patch(productPath(p.id), { version: 1, title: 'X' }).expect(403);
      expect((await as(bob).get(productPath(boltProduct.id, bolt)).expect(200)).body).toMatchObject(
        {
          title: 'Bolt thing',
          version: 1,
        },
      );
    });
  });

  describe('variants: one version for the whole product', () => {
    it('adding a variant → 201 with the product at the next version', async () => {
      const p = await newProduct('Tee');
      const res = await as(ana)
        .post(`${productPath(p.id)}/variants`, {
          version: 1,
          title: 'XL',
          sku: 'tee-xl',
          priceCents: 2000,
          stockQuantity: 3,
        })
        .expect(201);
      const body = res.body as Product;
      expect(body.version).toBe(2);
      expect(body.variants.map((v) => [v.title, v.sku, v.stockQuantity])).toEqual([
        ['V0', expect.any(String) as string, 5],
        ['XL', 'TEE-XL', 3],
      ]);
    });

    it('a SKU in use → 409 on sku; the version does not move (the whole change is undone)', async () => {
      const other = await newProduct('Has SKU');
      const p = await newProduct('Wants SKU');
      const res = await as(ana)
        .post(`${productPath(p.id)}/variants`, {
          version: 1,
          title: 'Copy',
          sku: other.variants[0]?.sku,
          priceCents: 1,
        })
        .expect(409);
      expect(errorsOf(res)?.map((e) => e.field)).toEqual(['sku']);
      expect(await load(p.id)).toMatchObject({ version: 1, variants: [expect.anything()] });
    });

    it('at most 100 variants → 409', async () => {
      const p = await newProduct('Many', 100);
      await as(ana)
        .post(`${productPath(p.id)}/variants`, {
          version: 1,
          title: 'One more',
          sku: 'MANY-101',
          priceCents: 1,
        })
        .expect(409);
    });

    it('editing a variant moves the product version; stock cannot be set here (adjustments, 10.3)', async () => {
      const p = await newProduct('Bowl');
      const v = p.variants[0];
      const res = await as(ana)
        .patch(`${productPath(p.id)}/variants/${v?.id}`, {
          version: 1,
          priceCents: 1499,
          title: 'Blue',
        })
        .expect(200);
      expect(res.body).toMatchObject({
        version: 2,
        variants: [{ title: 'Blue', priceCents: 1499 }],
      });
      await as(ana)
        .patch(`${productPath(p.id)}/variants/${v?.id}`, { version: 2, stockQuantity: 99 })
        .expect(400);
    });

    it("another product's variant, or an unknown one → 404, and the version stays", async () => {
      const a = await newProduct('A');
      const b = await newProduct('B');
      await as(ana)
        .patch(`${productPath(a.id)}/variants/${b.variants[0]?.id}`, { version: 1, priceCents: 1 })
        .expect(404);
      await as(ana)
        .patch(`${productPath(a.id)}/variants/${NOBODY}`, { version: 1, priceCents: 1 })
        .expect(404);
      expect((await load(a.id)).version).toBe(1);
      expect((await load(b.id)).variants[0]?.priceCents).toBe(1000);
    });

    it('a variant edit and a product edit from the same version: one wins, one gets 409', async () => {
      const p = await newProduct('Lamp');
      const results = await Promise.all([
        as(ana).patch(productPath(p.id), { version: 1, title: 'Desk Lamp' }),
        as(sam).patch(`${productPath(p.id)}/variants/${p.variants[0]?.id}`, {
          version: 1,
          priceCents: 1,
        }),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('deleting a variant: ?version= → 200 with the product; stale → 409 on the query field', async () => {
      const p = await newProduct('Pair', 2);
      const [first, second] = p.variants;
      const res = await as(ana)
        .delete(`${productPath(p.id)}/variants/${first?.id}?version=1`)
        .expect(200);
      expect(res.body).toMatchObject({ version: 2, variants: [{ id: second?.id }] });
      const stale = await as(ana)
        .delete(`${productPath(p.id)}/variants/${second?.id}?version=1`)
        .expect(409);
      expect(errorsOf(stale)).toEqual([
        { in: 'query', field: 'version', message: 'The product is now at version 2.' },
      ]);
      await as(ana)
        .delete(`${productPath(p.id)}/variants/${second?.id}`)
        .expect(400);
    });

    it('the last variant cannot be deleted → 409; it stays, and the version stays', async () => {
      const p = await newProduct('Single');
      const res = await as(ana)
        .delete(`${productPath(p.id)}/variants/${p.variants[0]?.id}?version=1`)
        .expect(409);
      expect((res.body as ProblemDetails).detail).toBe('A product needs at least one variant.');
      expect(await load(p.id)).toMatchObject({ version: 1, variants: [{ id: p.variants[0]?.id }] });
    });

    it('two people deleting the last two variants at once: one wins, the product keeps one', async () => {
      for (let round = 0; round < 5; round++) {
        const p = await newProduct(`Twins ${round}`, 2);
        const results = await Promise.all(
          p.variants.map((v) => as(ana).delete(`${productPath(p.id)}/variants/${v.id}?version=1`)),
        );
        expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
        expect((await load(p.id)).variants).toHaveLength(1);
      }
    });
  });
});

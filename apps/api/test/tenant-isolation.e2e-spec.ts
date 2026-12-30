// Store isolation (requirement N1), proven against the real Postgres as app_user.
// Plan: docs/plans/step-04-multi-tenancy.md, section 7.
//
// These tests deliberately write NO `WHERE store_id = ...` in their reads: they prove that
// Row-Level Security alone keeps stores apart. Feature code still filters by store (two layers).
import { Test, type TestingModule } from '@nestjs/testing';
import { ClsModule } from 'nestjs-cls';
import { AppConfigModule } from '../src/config/config.module.js';
import type { PrismaClient } from '../src/generated/prisma/client.js';
import { DatabaseModule } from '../src/platform/database/database.module.js';
import { PRISMA } from '../src/platform/database/prisma.js';
import { StoreContext } from '../src/platform/database/store-context.js';
import { TenantDb, type TenantTx } from '../src/platform/database/tenant-db.js';
import { resetTestDatabase } from './helpers/database.js';

/** Every table with a store_id that RLS must protect (Step 4, section 3). */
const STORE_TABLES = [
  'memberships',
  'roles',
  'role_permissions',
  'store_invitations',
  'products',
  'product_variants',
  'carts',
  'cart_items',
  'orders',
  'order_items',
] as const;

/** Tables with a store_id that are deliberately NOT store-isolated, and why. */
const NOT_ISOLATED: Record<string, string> = {
  audit_logs:
    'platform record of admin access; store_id is optional and admins read it (Step 4 s6)',
};

const A = '0190a000-0000-7000-8000-00000000000a';
const B = '0190b000-0000-7000-8000-00000000000b';
const ANA = '0190c000-0000-7000-8000-0000000000aa'; // member of A and B
const BOB = '0190c000-0000-7000-8000-0000000000bb'; // member of B only

/** Creates one row in each of the 10 store tables for `storeId`, through TenantDb (as the app will). */
async function seedStore(tx: TenantTx, storeId: string, ownerId: string, tag: string) {
  const role = await tx.role.create({ data: { storeId, name: 'Owner', isSystem: true } });
  await tx.rolePermission.create({
    data: { storeId, roleId: role.id, permissionKey: 'products:read' },
  });
  await tx.membership.create({ data: { storeId, userId: ownerId, roleId: role.id } });
  await tx.storeInvitation.create({
    data: {
      storeId,
      email: `invitee-${tag}@example.com`,
      roleId: role.id,
      invitedById: ownerId,
      tokenHash: `hash-${tag}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  const product = await tx.product.create({ data: { storeId, title: `${tag} mug`, slug: 'mug' } });
  const variant = await tx.productVariant.create({
    data: {
      storeId,
      productId: product.id,
      title: 'Default',
      sku: 'MUG-1',
      priceCents: 1999,
      stockQuantity: 5,
    },
  });
  const cart = await tx.cart.create({ data: { storeId } });
  await tx.cartItem.create({
    data: { storeId, cartId: cart.id, variantId: variant.id, quantity: 1 },
  });
  const order = await tx.order.create({
    data: {
      storeId,
      orderNumber: 1001,
      customerEmail: `shopper-${tag}@example.com`,
      shippingAddress: { city: 'Somewhere' },
      currency: 'USD',
      totalCents: 1999,
      idempotencyKey: `key-${tag}`,
      cartId: storeId,
    },
  });
  await tx.orderItem.create({
    data: {
      storeId,
      orderId: order.id,
      variantId: variant.id,
      productTitle: product.title,
      variantTitle: 'Default',
      sku: 'MUG-1',
      unitPriceCents: 1999,
      quantity: 1,
    },
  });
  return role;
}

describe('Store isolation (Row-Level Security, as app_user)', () => {
  let moduleRef: TestingModule;
  let tenantDb: TenantDb;
  let context: StoreContext;
  let prisma: PrismaClient;

  /** Runs `fn` in one TenantDb transaction for `storeId`. */
  const inStore = <T>(storeId: string, fn: (tx: TenantTx) => Promise<T>) =>
    context.run({ storeId }, () => tenantDb.run(fn));

  beforeAll(async () => {
    await resetTestDatabase();
    moduleRef = await Test.createTestingModule({
      imports: [AppConfigModule, ClsModule.forRoot({ global: true }), DatabaseModule],
    }).compile();
    await moduleRef.init();
    tenantDb = moduleRef.get(TenantDb);
    context = moduleRef.get(StoreContext);
    prisma = moduleRef.get(PRISMA);

    // Platform tables (no RLS): directly.
    await prisma.user.createMany({
      data: [
        { id: ANA, email: 'ana@example.com', passwordHash: 'x' },
        { id: BOB, email: 'bob@example.com', passwordHash: 'x' },
      ],
    });
    await prisma.store.createMany({
      data: [
        { id: A, slug: 'acme', name: 'Acme', currency: 'USD' },
        { id: B, slug: 'bolt', name: 'Bolt', currency: 'USD' },
      ],
    });
    // Store tables: through TenantDb, one store at a time.
    await inStore(A, (tx) => seedStore(tx, A, ANA, 'acme'));
    const roleB = await inStore(B, (tx) => seedStore(tx, B, BOB, 'bolt'));
    // Ana also works in Bolt (for the "own memberships across stores" test).
    await inStore(B, (tx) =>
      tx.membership.create({ data: { storeId: B, userId: ANA, roleId: roleB.id } }),
    );
  });

  afterAll(async () => {
    await moduleRef.close();
    await resetTestDatabase();
  });

  describe('no store table is forgotten', () => {
    it('every table with a store_id has RLS enabled, forced, and the store_isolation policy', async () => {
      const rows = await prisma.$queryRaw<
        { table: string; enabled: boolean; forced: boolean; policy: boolean }[]
      >`
        SELECT c.relname AS table,
               c.relrowsecurity AS enabled,
               c.relforcerowsecurity AS forced,
               EXISTS (SELECT 1 FROM pg_policies p
                       WHERE p.tablename = c.relname AND p.policyname = 'store_isolation') AS policy
        FROM information_schema.columns col
        JOIN pg_class c ON c.relname = col.table_name
        JOIN pg_namespace n ON n.oid = c.relnamespace AND n.nspname = col.table_schema
        WHERE col.table_schema = 'public' AND col.column_name = 'store_id'
        ORDER BY c.relname`;

      const isolated = rows.filter((r) => !(r.table in NOT_ISOLATED));
      // A new table with store_id must be added to STORE_TABLES (and get a policy) or to NOT_ISOLATED.
      expect(isolated.map((r) => r.table).sort()).toEqual([...STORE_TABLES].sort());
      for (const r of isolated) {
        expect({ table: r.table, enabled: r.enabled, forced: r.forced, policy: r.policy }).toEqual({
          table: r.table,
          enabled: true,
          forced: true,
          policy: true,
        });
      }
    });
  });

  describe.each(STORE_TABLES)('%s', (table) => {
    it('in store A, reading the whole table shows only rows of A', async () => {
      const rows = await inStore(A, (tx) =>
        tx.$queryRawUnsafe<{ store_id: string }[]>(`SELECT store_id::text FROM "${table}"`),
      );
      expect(rows.length).toBeGreaterThan(0);
      expect(new Set(rows.map((r) => r.store_id))).toEqual(new Set([A]));
    });

    it('in store A, a signed-in user who is also a member of B still sees only rows of A', async () => {
      // The "your own rows" policies (own_memberships, own_roles, ...) are for requests with no
      // store; inside a store they must not add the user's rows from other stores.
      const rows = await context.run({ storeId: A, userId: ANA }, () =>
        tenantDb.run((tx) =>
          tx.$queryRawUnsafe<{ store_id: string }[]>(`SELECT store_id::text FROM "${table}"`),
        ),
      );
      expect(new Set(rows.map((r) => r.store_id))).toEqual(new Set([A]));
    });

    it("in store A, updating B's rows changes nothing", async () => {
      const changed = await inStore(A, (tx) =>
        tx.$executeRawUnsafe(`UPDATE "${table}" SET store_id = store_id WHERE store_id = '${B}'`),
      );
      expect(changed).toBe(0);
    });

    it("in store A, deleting B's rows deletes nothing", async () => {
      const deleted = await inStore(A, (tx) =>
        tx.$executeRawUnsafe(`DELETE FROM "${table}" WHERE store_id = '${B}'`),
      );
      expect(deleted).toBe(0);
      // And B still has its rows.
      const [{ count }] = await inStore(B, (tx) =>
        tx.$queryRawUnsafe<[{ count: number }]>(`SELECT count(*)::int AS count FROM "${table}"`),
      );
      expect(count).toBeGreaterThan(0);
    });

    it('in store A, writing a row into B is refused', async () => {
      // Copy one of A's own rows, give it B's store_id (and a new id where there is one), insert it.
      const insertCopyIntoB = `
        INSERT INTO "${table}"
        SELECT (jsonb_populate_record(NULL::"${table}",
                  to_jsonb(t) || jsonb_build_object('store_id', '${B}')
                  || CASE WHEN to_jsonb(t) ? 'id' THEN jsonb_build_object('id', uuidv7()) ELSE '{}' END)).*
        FROM "${table}" t LIMIT 1`;
      await expect(inStore(A, (tx) => tx.$executeRawUnsafe(insertCopyIntoB))).rejects.toThrow(
        /row-level security/,
      );
    });

    it('with no store set, the table looks empty', async () => {
      // Plain Prisma, no TenantDb: nothing sets app.store_id.
      const [{ count }] = await prisma.$queryRawUnsafe<[{ count: number }]>(
        `SELECT count(*)::int AS count FROM "${table}"`,
      );
      expect(count).toBe(0);
    });
  });

  it("moving one of A's rows into B is refused (WITH CHECK)", async () => {
    await expect(
      inStore(A, (tx) => tx.$executeRawUnsafe(`UPDATE products SET store_id = '${B}'`)),
    ).rejects.toThrow(/row-level security/);
  });

  it('many requests for A and B at the same time each see only their own store', async () => {
    // 40 overlapping transactions on a pool of 10 connections, alternating stores.
    // pg_sleep keeps them open together, so connections are shared between stores.
    const results = await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const storeId = i % 2 === 0 ? A : B;
        return inStore(storeId, async (tx) => {
          await tx.$executeRaw`SELECT pg_sleep(0.02)`;
          const rows = await tx.$queryRaw<
            { store_id: string }[]
          >`SELECT store_id::text FROM products`;
          return { storeId, seen: rows.map((r) => r.store_id) };
        });
      }),
    );
    for (const { storeId, seen } of results) expect(seen).toEqual([storeId]);
  });

  it('a user sees their own memberships in every store, and nobody else (R4)', async () => {
    const asAna = await context.run({ userId: ANA }, () =>
      tenantDb.runForCurrentUser((tx) => tx.membership.findMany({ orderBy: { storeId: 'asc' } })),
    );
    expect(asAna.map((m) => [m.storeId, m.userId])).toEqual([
      [A, ANA],
      [B, ANA],
    ]);
  });

  it('a user cannot change their membership in another store', async () => {
    const changed = await context.run({ userId: ANA, storeId: A }, () =>
      tenantDb.run((tx) =>
        tx.$executeRawUnsafe(
          `DELETE FROM memberships WHERE store_id = '${B}' AND user_id = '${ANA}'`,
        ),
      ),
    );
    expect(changed).toBe(0);
  });

  describe('app_user cannot escape', () => {
    it('cannot switch Row-Level Security off', async () => {
      await expect(
        prisma.$executeRawUnsafe('ALTER TABLE products DISABLE ROW LEVEL SECURITY'),
      ).rejects.toThrow(/must be owner/);
    });

    it('cannot become the table owner', async () => {
      await expect(prisma.$executeRawUnsafe('SET ROLE app_owner')).rejects.toThrow(
        /permission denied/,
      );
    });

    it('cannot change the permission catalog', async () => {
      await expect(
        prisma.$executeRawUnsafe(
          `INSERT INTO permissions (key, scope, description) VALUES ('god:mode', 'store', 'x')`,
        ),
      ).rejects.toThrow(/permission denied/);
    });

    it('cannot change or erase the audit log', async () => {
      await prisma.auditLog.create({
        data: { actorUserId: ANA, action: 'admin.store.orders.read', storeId: A },
      });
      await expect(prisma.$executeRawUnsafe(`UPDATE audit_logs SET action = 'x'`)).rejects.toThrow(
        /permission denied/,
      );
      await expect(prisma.$executeRawUnsafe('DELETE FROM audit_logs')).rejects.toThrow(
        /permission denied/,
      );
    });
  });
});

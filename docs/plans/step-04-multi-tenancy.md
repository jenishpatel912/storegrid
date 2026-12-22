# Step 4: Multi-tenancy: keeping stores apart in one database

**Status:** approved (2026-12-22). The user asked Claude to make the technical decisions (scalable,
robust, production grade); all recommendations below were taken: store in the URL path, `TenantDb.run`
per use case, admins see one store at a time through RLS (no bypass role), `audit_logs` added.

## In simple words

Think of StoreGrid as **one apartment building** (one database) with many **flats** (stores).

1. **Every box has a flat number** (`store_id` on every row).
2. **The URL says which flat you are visiting**: `/stores/acme/...`.
3. **The building has a guard at every door** (Row-Level Security). Even if our code asks for "all
   orders", Postgres hands back only the orders of the flat you are visiting.
4. **Your visitor badge is valid for one visit only** (the setting lasts one transaction), so the next
   visitor can never walk in with your badge.
5. **No master key exists.** Super Admins visit one flat at a time through the same guard, and every
   visit is written in a logbook nobody can erase (`audit_logs`).
6. **If a flat grows too big**, it can later move to its own building: only the "which building?" lookup
   changes, nothing else.

**What this decides:** how every request knows which store it is for, and how we make sure a request
for store A can never read or change store B's data, even with a bug in a query (requirement **N1**).
Built on the approved schema (Step 3), where every store table has `store_id`.

**Not decided here:** who the user is and what they may do (Step 5, auth and guards), caching (Phase 2).

---

## 1. The problem

All stores share the same tables. One forgotten `WHERE store_id = …` and acme sees bolt's orders.
In a big codebase someone *will* forget once. So isolation must not depend on every developer
remembering every time.

### Ways SaaS products isolate tenants

| Model | How | Good | Bad |
|---|---|---|---|
| **Shared tables + `store_id` filter in code** | Every query adds the filter | Simple | One forgotten filter = a data leak |
| **Shared tables + Row-Level Security (recommended)** | Postgres adds the filter itself, on every query | Forgotten filter = empty result, not a leak. One database to run | Must set "current store" on each transaction correctly |
| Schema per store | `acme.products`, `bolt.products` | Strong isolation | Migrations × number of stores; thousands of schemas get slow |
| Database per store | Each store its own database | Strongest, can move big stores | Expensive, complex; we agreed: later, and only for big stores |

We use **shared tables + Row-Level Security**, *and* still write `store_id` filters in our queries.
Our filter is the normal path (and lets the indexes work); RLS is the safety net that catches the day
someone forgets.

---

## 2. How a request finds its store

The store goes **in the URL path** of the API:

| Who | Example | Where the store comes from |
|---|---|---|
| Shopper (storefront) | `GET /storefront/acme/products` | Store **slug** in the path → look up `stores` by slug → `store_id` |
| Merchant (dashboard) | `PATCH /stores/{storeId}/products/123` | Store **id** in the path. Step 5's guard checks the user is a member |
| Super Admin | `GET /admin/stores/{storeId}/orders` | Store id in the path. Step 5's guard checks the platform permission |
| No store | `POST /auth/login`, `GET /me/stores`, `GET /admin/stores` | None: these do not touch store tables (see section 5) |

The shopper still *sees* `acme.storegrid.local` in the browser; the frontend reads its own subdomain
and calls the API with `acme` in the path.

| Option | Good | Bad |
|---|---|---|
| **Path (recommended)** | Visible in logs and URLs, easy to test with curl, cache-friendly later (Phase 2 CDN key = URL) | Slightly longer URLs |
| Header (`X-Store-Id`) | Short URLs | Hidden state; easy to forget in tests; caches must be told about it |
| API on subdomain (`acme.api…`) | Matches what the shopper sees | Needs wildcard DNS and TLS even locally; for later, if custom domains come |

---

## 3. How Postgres enforces it (Row-Level Security)

### Two database roles

| Role | Used by | Can |
|---|---|---|
| `app_owner` | Migrations only | Owns the tables, changes the schema |
| `app_user` | The running API | Read and write rows. **Not** the owner, **no** `BYPASSRLS`, so RLS always applies to it |

If the API connected as the owner, RLS would be skipped. That is the most common RLS mistake, so the
API never gets the owner's password. We also turn on `FORCE ROW LEVEL SECURITY`, so even the owner is
filtered unless it says otherwise.

### One policy per store table

```sql
ALTER TABLE products ENABLE ROW LEVEL SECURITY;
ALTER TABLE products FORCE ROW LEVEL SECURITY;

CREATE POLICY store_isolation ON products
  USING      (store_id = current_setting('app.store_id', true)::uuid)   -- which rows you can see/change
  WITH CHECK (store_id = current_setting('app.store_id', true)::uuid);  -- which rows you can write
```

- `USING` filters reads, updates and deletes: bolt's rows are invisible.
- `WITH CHECK` blocks writes: inserting a row with bolt's `store_id` while in acme fails.
- **No store set = no rows.** `current_setting(…, true)` returns NULL, and nothing equals NULL. It fails
  closed: forgetting to set the store gives empty results, never everything.

**Tables with RLS (10):** `memberships`, `roles`, `role_permissions`, `store_invitations`, `products`,
`product_variants`, `carts`, `cart_items`, `orders`, `order_items`.
**Without RLS:** `users`, `stores`, `permissions`, all `platform_*` tables: they do not belong to one
store. Platform tables are protected by Step 5's guards.

### Setting the store, safely

Each unit of work runs in a transaction that starts with:

```sql
SELECT set_config('app.store_id', '<store uuid>', true);   -- true = only for this transaction
```

**Why "only for this transaction" matters:** the API reuses a small pool of database connections. A
session-wide setting would stay on the connection, and the *next* request using it, maybe for another
store, would inherit acme's id. Transaction-local settings vanish at `COMMIT`/`ROLLBACK`. This also
keeps working when we add a connection pooler (PgBouncer) later.

---

## 4. How the store id travels through our code

```
HTTP request /stores/{storeId}/products
  │
  ├─ StoreContext middleware   puts storeId into the request context (AsyncLocalStorage, via nestjs-cls)
  │                            storefront: slug → stores lookup → storeId
  ├─ Step 5 guards             who are you, may you do this in this store?
  ├─ Controller → Service      no storeId parameter passed around by hand
  │
  └─ TenantDb.run(tx => …)     opens a transaction, runs set_config('app.store_id', <from context>, true),
                               then the repository code inside uses tx
```

- **AsyncLocalStorage** is like a per-request global: any code during this request can read "the
  current store" without it being passed through every function.
- **`TenantDb`** (in `platform/database/`) is the *only* way modules get a database handle for store
  tables. One use case = one `TenantDb.run(...)` = one transaction. Checkout already needs a transaction
  (stock, order number, order), so this fits.
- If there is no store in the context, `TenantDb.run` throws immediately: a clear error, not silent
  empty results.

| Option | Good | Bad |
|---|---|---|
| **`TenantDb.run` per use case (recommended)** | Explicit, short transactions, easy to test | Each service method must call it |
| One transaction for the whole HTTP request (interceptor) | Nothing to remember | Holds a connection for the whole request, even while waiting on other things; hurts under load |
| Prisma extension that wraps every single query in its own transaction | Invisible | Two queries of one use case are not atomic together; hides what happens, which is bad for learning |

---

## 5. The awkward cases

| Case | Problem | Solution |
|---|---|---|
| **"Which stores am I in?"** (R4, after sign-in) | Needs memberships across all stores, but RLS shows one store | A second setting, `app.user_id`. The memberships policy also allows `user_id = current_setting('app.user_id', true)::uuid`: you always see *your own* memberships, in any store, and nobody else's |
| **Accepting an invite** (R3) | Only the token is known, not the store | The invite link includes the store: `/invite/{storeId}/{token}`. Set that store, then look the token up. A wrong store simply finds nothing |
| **Storefront slug → store** | Need the store before a store is set | `stores` has no RLS (slug, name and currency are public anyway) |
| **Creating a store** (R1) | The store does not exist yet | Insert the store first (no RLS), then set `app.store_id` to the new id and create its roles and the owner's membership, all in one transaction |
| **Super Admin sees a store** (R15) | Must read another store's data | See section 6 |

---

## 6. Super Admin access, and the audit log

**Admins see one store at a time, through the same RLS.** `/admin/stores/{storeId}/orders`: Step 5's
guard checks the platform permission, then the store context is set to that store, exactly like a
merchant request. No special database role that skips RLS exists, so there is no "skip" path to misuse
or leak through.

| Option | Good | Bad |
|---|---|---|
| **Set the store context, like a merchant (recommended)** | No bypass exists at all; same code paths, same tests | Reports across all stores need something else (later: a read-only reporting role or a data warehouse) |
| Database role with `BYPASSRLS` for admin routes | Can query all stores at once | A second connection pool that sees everything; one wrong import and a store route uses it |
| Policy that also allows `app.is_admin = on` | One pool | Any bug that sets the flag opens every store |

The list of all stores (`GET /admin/stores`) reads the `stores` table, which has no RLS.

**Every admin access is logged**, a new table (schema plan updated once this is approved):

| `audit_logs` | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `actor_user_id` | uuid FK → users | Who |
| `action` | text | `admin.store.orders.read` |
| `store_id` | uuid, nullable | Which store, if any |
| `metadata` | jsonb | Request path, ids involved |
| `created_at` | timestamptz | |

- **Append-only:** `app_user` gets `INSERT` and `SELECT` on it, never `UPDATE` or `DELETE`. Even a bug,
  or someone with the API's database password, cannot erase the trail.
- Written in the same transaction as the admin's read, so there is no access without a log line.
- Index `(store_id, created_at DESC)`: "who looked at my store?" later.

---

## 7. Proving it works (tests)

Against a real Postgres, connected as `app_user`, with two stores A and B:

| Test | Expected |
|---|---|
| In A, read each store table | Only A's rows |
| In A, update / delete B's row by id | 0 rows changed |
| In A, insert a row with B's `store_id` | Error (`WITH CHECK`) |
| No store set, read any store table | 0 rows |
| `TenantDb.run` with no store in context | Throws |
| Two requests for A and B at the same time on the same pool | Each sees only its own store (no setting leaks between connections) |
| `app_user` tries `ALTER TABLE … DISABLE ROW LEVEL SECURITY` or `SET ROLE app_owner` | Permission denied |
| Own memberships across stores (R4) | Mine in every store; nobody else's |
| `app_user` updates or deletes an `audit_logs` row | Permission denied |

The first three run for **each of the 10 RLS tables** (CLAUDE.md: every tenant table gets an isolation test).

---

## 8. Ready for database-per-store later

All store data goes through `TenantDb`, which already knows the current store. Moving a big store to
its own database later means: `stores` gets a column saying where its data lives, and `TenantDb` picks
the connection from it. Modules do not change. Nothing of this is built now.

---

## 9. What gets built from this plan (in Step 6+, after Step 5 is planned)

- Migration: the two roles, `ENABLE`/`FORCE` RLS and a policy on the 10 tables, grants, `audit_logs`.
- `platform/database/`: `TenantDb`, the store context (nestjs-cls).
- Store-context middleware for `/storefront/:slug`, `/stores/:storeId`, `/admin/stores/:storeId`.
- The isolation tests in section 7.

---

## Decisions

1. Store in the **URL path** (section 2).
2. **`TenantDb.run` per use case** (section 4).
3. **Admins see one store at a time through RLS**, with no bypass role (section 6).
4. **`audit_logs`** added: 18 tables (recorded in the Step 3 schema plan).

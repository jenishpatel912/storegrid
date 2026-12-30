# Step 3: Database schema for Phase 1

**Status:** approved (2026-12-22).

**What this decides:** the tables, columns, relations and constraints for Phase 1.
Every table points back to the requirements in `step-01-requirements.md` (R1–R16).
How tenant isolation is *enforced* (Row-Level Security) is Step 4; here we only make sure the
tables carry what it needs.

**Decided so far (2026-12-22):** custom roles built from permissions (RBAC) for stores *and* for the
platform; Super Admin seeded by a command; platform admins can see every store's data; the build is
split into Phase 1a and 1b (section 9).

---

## 1. How we got from stories to tables

Read the stories and pick out the **nouns** that need to be remembered:

| Story says | Noun → table |
|---|---|
| R1 "a merchant signs up and creates a store" | `users`, `stores` |
| R3, R4 "invite staff with a role", "belong to several stores" | `store_invitations`, `memberships` |
| R14 "custom roles made of permissions" | `permissions`, `roles`, `role_permissions` |
| R15, R16 "platform staff with their own roles" | `platform_roles`, `platform_role_permissions`, `platform_members`, `platform_invitations` |
| R5 "products" | `products` |
| R6, R7 "variants with SKU, price, stock" | `product_variants` |
| R10 "cart" | `carts`, `cart_items` |
| R11–R13 "checkout", "orders", "status" | `orders`, `order_items` |

**17 tables**, in three groups.

---

## 2. The big picture

```
 Platform tables (not tied to a store)     Store tables (every row belongs to ONE store: store_id)
 ┌──────────────────────────────────┐      ┌─────────────────────────────────────────────────┐
 │ users          stores            │      │ Access:   memberships   roles   role_permissions│
 │ permissions    (shared catalog)  │      │           store_invitations                     │
 │ platform_roles                   │      │ Catalog:  products      product_variants        │
 │ platform_role_permissions        │      │ Shopping: carts         cart_items              │
 │ platform_members                 │      │ Orders:   orders        order_items             │
 │ platform_invitations             │      └─────────────────────────────────────────────────┘
 └──────────────────────────────────┘
```

How access fits together:

```
                 ┌──────────── permissions (key, scope) ────────────┐
                 │ scope = 'store'                scope = 'platform'│
                 ▼                                                  ▼
   role_permissions ──> roles (per store)         platform_role_permissions ──> platform_roles
                          ▲                                                       ▲
   users ──< memberships ─┘ (store_id, user_id)   users ──── platform_members ────┘ (user_id)
```

**"Store" = "tenant".** In system design the customer who gets their own isolated slice of the app is
called a *tenant*. In StoreGrid a tenant is a store, so the table is `stores` and the column is
`store_id`: it reads like the business, and the concept is the same.

---

## 3. Rules that apply to every table

| Rule | Why |
|---|---|
| `id` is a **UUIDv7** | Unique without asking the database, safe to show in URLs (not guessable like 1, 2, 3), and time-ordered, so new rows go at the end of the index like an auto-increment would |
| `created_at`, `updated_at` as `timestamptz` (UTC) | Every row says when it changed; time zones never cause bugs |
| Table names plural, `snake_case`; columns `snake_case` | SQL convention. Code uses camelCase (`priceCents`) and Prisma maps between them |
| **Every store table has `store_id`**, even child tables like `order_items` | So every row can be filtered by store **without a join**. Step 4's Row-Level Security needs this, and so does moving a store to its own database later |
| **References inside a store include `store_id`**: `FOREIGN KEY (store_id, role_id) REFERENCES roles (store_id, id)` | A row can never point at another store's row (e.g. acme's membership using bolt's "Manager" role), even with a bug in the code. The parent needs `UNIQUE (store_id, id)` for this |
| Money = integer cents | `19.99` as a float can become `19.989999`. `1999` cents never does |
| The database enforces rules too (`UNIQUE`, `CHECK`, foreign keys) | App code has bugs; the database is the last line of defence |

---

## 4. Table by table: people and stores

### `users` (R1, R2): a person who can sign in

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `email` | text, **unique** | Stored lowercase, so `Ana@x.com` and `ana@x.com` are the same person |
| `password_hash` | text | Never the password itself |
| `created_at`, `updated_at` | timestamptz | |

Merchants and platform staff are both `users`. There is **no `user_type` column**: what a person may do
comes from their rows in `memberships` (per store) and `platform_members`, so one person can be both.
Shoppers are not users in Phase 1 (guest checkout).

### `stores` (R1): the tenant

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `slug` | text, **unique** | The store's address: `acme` → `acme.storegrid.local` |
| `name` | text | Display name |
| `currency` | char(3) | `USD`, `EUR`, `INR` … one per store (Q4) |
| `next_order_number` | int, default 1001 | Counter for human-friendly order numbers (see `orders`) |
| `created_at`, `updated_at` | timestamptz | |

---

## 5. Table by table: roles and permissions (RBAC)

### The idea

- A **permission** is one thing the code checks, like `products:write`. Only developers add them, because
  code must check them. They are rows in `permissions`, filled by a migration.
- A **role** is a named set of permissions that a merchant (or Super Admin) creates: "Packer" =
  `orders:read` + `orders:write`.
- A person gets **one role per store** (`memberships.role_id`) and at most **one platform role**
  (`platform_members.role_id`).

### `permissions` (R14, R16): the catalog of what can be checked

| Column | Type | Notes |
|---|---|---|
| `key` | text PK | `products:write`, `stores:read`. Stable names, never renamed |
| `scope` | text, `CHECK (scope IN ('store', 'platform'))` | Which side may use it |
| `description` | text | Shown in the role editor |
| | | `UNIQUE (key, scope)`, so role tables can reference both columns (below) |

Phase 1 permissions: store scope: `products:read`, `products:write`, `orders:read`, `orders:write`,
`members:manage`, `roles:manage`, `store:settings`. Platform scope: `stores:read`,
`platform_members:manage`, `platform_roles:manage`.

### `roles`, `role_permissions` (R3, R14): a store's roles

| `roles` | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `store_id` | uuid FK → stores | `UNIQUE (store_id, id)` for the composite references |
| `name` | text | `UNIQUE (store_id, name)`: one "Manager" per store |
| `is_system` | boolean | `true` for **Owner**: has every store permission, cannot be edited or deleted |
| `created_at`, `updated_at` | timestamptz | |

| `role_permissions` | Type | Notes |
|---|---|---|
| `store_id` | uuid | |
| `role_id` | uuid | `FK (store_id, role_id) → roles (store_id, id)`, `ON DELETE CASCADE` |
| `permission_key` | text | |
| `scope` | text, `CHECK (scope = 'store')` | `FK (permission_key, scope) → permissions (key, scope)`: **a store role can never hold a platform permission** |
| | | **PK = (`role_id`, `permission_key`)** |

Creating a store also creates its **Owner** role (all store permissions) and a default **Staff** role
(products and orders), in the same transaction.

### `memberships` (R1, R3, R4): who works in which store, with which role

| Column | Type | Notes |
|---|---|---|
| `store_id` | uuid FK → stores | |
| `user_id` | uuid FK → users | |
| `role_id` | uuid | `FK (store_id, role_id) → roles (store_id, id)`, `ON DELETE RESTRICT`: a role still in use cannot be deleted |
| `created_at` | timestamptz | |

**Primary key = (`store_id`, `user_id`)**: a person is in a store at most once. A classic
**many-to-many** table: one user ↔ many stores, one store ↔ many users.

### `store_invitations` (R3): an invite waiting to be accepted

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `store_id` | uuid FK → stores | |
| `email` | text | Lowercase. The person may not have an account yet |
| `role_id` | uuid | `FK (store_id, role_id) → roles (store_id, id)` |
| `invited_by` | uuid FK → users | |
| `token_hash` | text, **unique** | The link carries the real token; only its hash is stored, so a database leak gives no working links |
| `expires_at` | timestamptz | 7 days |
| `created_at` | timestamptz | |

The table holds only invites that are still **waiting** (changed in Step 9, migration
`20261224120000_waiting_invitations_only`): `UNIQUE (store_id, email)`, at most one per person per
store. Accepting = in one transaction, insert the membership and **delete** the invite, so a link
works only once; the history (who invited whom, when accepted) is in `audit_logs`. Before Step 9
accepted invites were kept with an `accepted_at` column, but with `RESTRICT` they would have
blocked deleting their role forever.

### Platform side (R15, R16): same pattern, no `store_id`

| Table | Columns | Notes |
|---|---|---|
| `platform_roles` | `id`, `name` UNIQUE, `is_system`, timestamps | **Super Admin** is the system role: every platform permission, cannot be edited or deleted |
| `platform_role_permissions` | `role_id` FK, `permission_key`, `scope CHECK (scope = 'platform')` | `FK (permission_key, scope) → permissions (key, scope)`. PK = (`role_id`, `permission_key`) |
| `platform_members` | `user_id` **PK** FK → users, `role_id` FK → platform_roles (RESTRICT), `invited_by` FK → users (nullable: the seeded one has none), `created_at` | PK on `user_id` = at most one platform role per person |
| `platform_invitations` | same columns as `store_invitations`, without `store_id` | Phase 1b |

**The first Super Admin** is created by a command run on the server (`pnpm seed:super-admin`), never
through the API. Nobody can sign up into the platform side.

### Rules the code enforces (the database cannot)

| Rule | Why |
|---|---|
| A store always has at least one Owner; the platform at least one Super Admin | Nobody gets locked out. Checked in the same transaction that changes a membership |
| **You cannot grant what you do not have**: a role you create, edit or assign may only contain permissions you hold yourself | Stops someone with `roles:manage` making a role more powerful than their own (privilege escalation) |
| `is_system` roles cannot be edited or deleted | Owner and Super Admin always mean "everything" |

### How a request is checked

```
PATCH /products/123   on acme, by ana
  StoreGuard:    SELECT 1 FROM memberships m
                 JOIN role_permissions rp ON rp.role_id = m.role_id
                 WHERE m.store_id = acme AND m.user_id = ana AND rp.permission_key = 'products:write'
                 → a row: continue · no row: 403

GET /admin/stores     by ana
  PlatformGuard: same question against platform_members + platform_role_permissions
```

Both are primary-key lookups, so they stay fast at any number of stores and roles. The login token
holds only `user_id`, never permissions: permissions in a token go stale when a role changes, and the
token would grow with every store. Phase 2 caches each user's permissions per store in Redis and clears
the entry when a role or membership changes.

**Platform staff who are also store members** (rare) need nothing special: each guard reads only its
own table. Admin power never turns into store power by itself: an admin looks into a store through
`/admin/stores/:id/...`, never as that store's Owner.

**Admins see every store (R15):** Row-Level Security (Step 4) blocks cross-store reads, so Step 4 decides
how admin routes are allowed through, and adds an audit log of every admin access.

---

## 6. Table by table: catalog, carts, orders

### `products` (R5, R8)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `store_id` | uuid FK → stores | |
| `title` | text | |
| `slug` | text | URL name, `blue-mug`. **Unique per store**: `UNIQUE (store_id, slug)`, so two stores can both have `blue-mug` |
| `description` | text, nullable | |
| `status` | enum `draft` / `active` / `archived` | Shoppers only see `active` (R5) |
| `version` | int, default 1 | **Optimistic locking (R8)**, explained below |
| `created_at`, `updated_at` | timestamptz | |

**How `version` stops lost updates (R8):** Ana and Raj both open product v1. Ana saves:
`UPDATE … SET title = …, version = 2 WHERE id = … AND version = 1` → 1 row changed. Raj saves the
same statement with `version = 1` → **0 rows changed**, because it is now 2. The app sees 0 and tells Raj
"someone changed this, reload". No locks held while people are typing.

### `product_variants` (R6, R7): what is actually bought

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `store_id` | uuid FK → stores | |
| `product_id` | uuid | `FK (store_id, product_id) → products (store_id, id)` |
| `title` | text | `Large / Blue`, or `Default` for a simple product |
| `sku` | text | Stock-keeping unit. `UNIQUE (store_id, sku)` |
| `price_cents` | int, `CHECK (price_cents >= 0)` | Currency comes from the store |
| `stock_quantity` | int, `CHECK (stock_quantity >= 0)` | **The database refuses to go below 0: the last line of defence against overselling (R11)** |
| `created_at`, `updated_at` | timestamptz | |

Why variants and not price/stock on the product: a T-shirt in S and XL has one product page but two
prices and two stock counts. A simple product just has one variant, so code never needs two paths.

### `carts`, `cart_items` (R10)

| `carts` | Type | Notes |
|---|---|---|
| `id` | uuid PK, **UUIDv4** | The browser keeps this id in a cookie: for a guest, the cookie *is* their identity. So it must not be guessable: a random v4 (122 random bits), not our usual time-based v7 (Step 11) |
| `store_id` | uuid FK → stores | The **shop** this cart is in, not a store member. An order belongs to one store (one merchant, one currency, one stock), so a cart does too. A shopper visiting two stores has two carts |
| `created_at`, `updated_at` | timestamptz | Old carts can be cleaned up later |

| `cart_items` | Type | Notes |
|---|---|---|
| `cart_id` | uuid | `FK (store_id, cart_id) → carts (store_id, id)` |
| `variant_id` | uuid | `FK (store_id, variant_id) → product_variants (store_id, id)`: acme's cart cannot hold bolt's product |
| `store_id` | uuid | |
| `quantity` | int, `CHECK (quantity > 0)` | |
| | | **PK = (`cart_id`, `variant_id`)**: adding the same item again raises the quantity instead of adding a row |

No price in the cart: the cart always shows **current** prices (R10). The price is copied only at checkout.
Phase 2 moves carts to Redis; having them in Postgres first shows *why* that move helps.

**Why no `user_id`:** shoppers have no account in Phase 1 (Q2). When shopper accounts come, carts get a
nullable `customer_id` (NULL = guest) and the guest cart is merged into the customer's on login. That is
an added column, so nothing here has to change.

### `orders` (R11, R12, R13)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `store_id` | uuid FK → stores | |
| `order_number` | int | Human-friendly: `#1001`, `#1002` per store. `UNIQUE (store_id, order_number)` |
| `status` | enum `paid` / `shipped` / `delivered` / `cancelled` | Starts as `paid` (fake payment, Q1). Allowed moves are checked in code (R13) |
| `customer_email` | text | Guest checkout (Q2) |
| `shipping_address` | jsonb | Name, lines, city, postcode, country (see "Choices" below) |
| `currency` | char(3) | Copied from the store at checkout |
| `total_cents` | int, `CHECK (total_cents >= 0)` | |
| `idempotency_key` | text | Sent by the browser with "Pay". `UNIQUE (store_id, idempotency_key)`: **a double click cannot create two orders (R11)** |
| `cart_id` | uuid | Added in Step 12: the cart the order came from (no foreign key: the cart is deleted at checkout). A replayed "Pay" must name the key **and** this cart |
| `created_at`, `updated_at` | timestamptz | |

**Order numbers:** at checkout, in the same transaction:
`UPDATE stores SET next_order_number = next_order_number + 1 WHERE id = … RETURNING next_order_number - 1`.
The row lock on that store means two checkouts at the same moment get different numbers. Why not a
global auto-increment? Store A's first order would be `#58213`, and it would leak how busy other stores are.

### `order_items` (R11, R12)

| Column | Type | Notes |
|---|---|---|
| `id` | uuid PK | |
| `store_id` | uuid | |
| `order_id` | uuid | `FK (store_id, order_id) → orders (store_id, id)` |
| `variant_id` | uuid | `FK (store_id, variant_id) → product_variants (store_id, id)`, `RESTRICT` |
| `product_title`, `variant_title`, `sku` | text | **Snapshot** at purchase |
| `unit_price_cents` | int | **Snapshot** at purchase |
| `quantity` | int, `CHECK (quantity > 0)` | |

**Why copy titles and prices (R12):** if the merchant changes the price tomorrow, last week's order
must still show what the shopper actually paid. Orders are a **record of the past**; products are the
**present**. This is deliberate duplication, and it is normal in commerce systems.

---

## 7. Indexes (how the database finds rows fast)

`UNIQUE` constraints and primary keys already create indexes. On top of those:

| Index | Serves |
|---|---|
| `products (store_id, created_at DESC)` | R5/R9 product lists, newest first, page by page |
| `product_variants (product_id)` | Loading a product's variants |
| `orders (store_id, created_at DESC)` | R12 order list |
| `order_items (order_id)` | Loading an order's lines |
| `memberships (user_id)` | R4 "which stores am I in?" at sign-in |

The permission check needs no extra index: it uses the primary keys of `memberships` and
`role_permissions`.

**Rule of thumb:** indexes on store tables start with `store_id`, because nearly every query says
"in this store, …". An index on `created_at` alone would scan every store's rows.

We only add indexes a real query needs. Each index makes writes a bit slower.

---

## 8. What happens on delete

| Deleting | Effect | Why |
|---|---|---|
| A product **with no orders** | Its variants and cart items go too (`CASCADE`) | Nothing refers to it |
| A product **that has been ordered** | **Refused** (`RESTRICT` from `order_items`) → the merchant archives it instead | Orders must keep pointing at what was sold |
| A cart | Its items go too (`CASCADE`) | |
| A role **still assigned to someone** | **Refused** (`RESTRICT` from memberships) → reassign people first | Nobody ends up without a role |
| A role with nobody on it | Its permission rows go too (`CASCADE`) | |
| An invitation | Deleted when accepted or revoked (since Step 9) | The record of who invited whom is in `audit_logs`; a kept row would block deleting its role (`RESTRICT`) |
| A store or user | Not possible in Phase 1 | Deleting a whole tenant is its own feature (data export, legal rules) |

---

## 9. Phases

The schema is designed in full now; the build is split.

| Phase | Builds |
|---|---|
| **1a** | All tables except `platform_invitations`. Store side: custom roles, invitations, permission checks. Platform side: Super Admin seeded by command, admin routes to see every store |
| **1b** | Platform side: Super Admin creates platform roles and invites platform staff (`platform_invitations`) |

---

## 10. Choices made, and the alternatives

| Choice | Alternative | Why this one, for now |
|---|---|---|
| Custom roles from permissions (RBAC) | Fixed `owner` / `staff` enum | Merchants and the platform both need their own roles; fixed roles would need a migration for each new one |
| Permissions as rows with a `scope` | Permission names only in code | Foreign keys reject typos, the role editor can list them, and `scope` keeps store and platform apart in the database |
| One role per membership | Several roles per person | Simpler checks and UI. Several roles = a `membership_roles` table later |
| Separate platform tables | Store tables with `store_id = NULL` for platform roles | NULL `store_id` would break Row-Level Security and the composite keys, and mixing the two makes escalation bugs easier |
| Composite foreign keys with `store_id` | Plain `FK → id` | Cross-store references become impossible, not just unlikely |
| Invitation token stored as a hash | Store the token | Same reason passwords are hashed |
| Stock as a column on `product_variants` | Separate `inventory` table | One less table and join. When flash sales need stock reservations (Phase 4), stock moves to its own table |
| Shipping address as `jsonb` | Separate columns or an `addresses` table | It is only ever displayed as a whole, never searched or joined; it is a snapshot that never changes |
| Variant described by a `title` (`Large / Blue`) | Option tables (`option: Size`, `value: Large`) | Enough for Phase 1; option tables add 2–3 tables for filters we do not have yet |
| Carts in Postgres | Carts in Redis | Redis is Phase 2; this lets us measure the difference |
| `store_id` repeated on child tables | Only on parent tables, join to find the store | Isolation without joins (Step 4), and simpler later moves to a dedicated database |
| Sessions / tokens | — | Not in this schema: decided in Step 5 (auth) |

---

## 11. Added by Step 4

`audit_logs` (18th table): an append-only record of every Super Admin access to a store. Columns,
rules and why: `step-04-multi-tenancy.md`, section 6.

## 11b. Added by Step 5

`sessions` (19th table): one row per signed-in device, holding only the hash of the refresh token.
Columns and why: `step-05-auth.md`, section 2.

## 12. Not in this schema

Order status history, outbox (events), API keys, store settings,
store suspension, images, categories, shopper accounts: each is added in the plan of the feature that
needs it.

---

## Questions for you

1. Is `stores` / `store_id` clear, or do you prefer the general term `tenants` / `tenant_id`?
2. Any table or column whose purpose is not clear? (That is the main point of this step.)
3. Agree with the choices in section 10 and the split in section 9?

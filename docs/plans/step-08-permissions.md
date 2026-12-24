# Step 8: Permissions

**Status:** approved (2026-12-23). **Built** (2026-12-24) in pieces 8.1 to 8.4; changes are noted under each decision ("Added / Changed while building"). The seed command refuses when a Super Admin exists (user's choice). Technical choices made by Claude at the user's request
(scalable, robust, production grade).

**What this builds:** the "may this person do this?" check on every store and admin route, the
"which stores am I in?" list (R4), the first Super Admin (R15), and the first admin routes with an
audit log. Follows the approved plans `step-03-schema.md` (roles and permissions), `step-04-multi-tenancy.md`
(store in the URL, admin access through RLS, audit log) and `step-05-auth.md` (section 4).

**Not in this step:** invitations (R3) and custom roles (R14, the "you cannot grant what you do not
have" rule) are Step 9. Products and orders, the routes these permissions mostly protect, are Step 10+.

---

## In simple words

Step 7 built the **front door**: are you signed in? Step 8 builds the **office doors**:

1. Every store route names the permission it needs, for example `products:write`. On each request we
   ask the database: "is this person a member of *this* store, with a role that has *this* permission?"
   No → **403**. The answer is read live, so removing someone takes effect at once, even if their
   15-minute access token is still valid.
2. Admin routes work the same way, with **platform** roles instead of store roles. Being a Super Admin
   never makes you a store's Owner: admins look into a store only through `/admin/...` routes, and
   every such look is written to the audit log in the same transaction.
3. The first Super Admin is made by a command on the server (`pnpm seed:super-admin`), never by sign-up.

---

## The pieces, in order

| # | Piece | You can run and see |
|---|---|---|
| 8.1 | **Store permissions:** the permission list in code, `@RequirePermission(...)`, the store taken from the URL, and two first store routes: `GET /stores/{storeId}` (any member) and `PATCH /stores/{storeId}` (rename, needs `store:settings`) | Owner renames the store → 200. Staff tries → 403. Someone from another store → 403 |
| 8.2 | **`GET /me/stores`** (R4): my stores, my role and my permissions in each | Sign in, list your stores |
| 8.3 | **Platform permissions + `pnpm seed:super-admin`** (R15) | Run the command, then `GET /me` says `isPlatformStaff: true` |
| 8.4 | **Admin routes:** `GET /admin/stores` (list, paged) and `GET /admin/stores/{storeId}` (one store, audit-logged) | Super Admin sees all stores; a store Owner gets 403; the audit log has a row per look |

---

## Decisions

### How a store route is checked (8.1)

```
PATCH /stores/{storeId}      Authorization: Bearer …
  1. AuthGuard (global, Step 7)        valid token? → user is known
  2. StorePermissionGuard (this step)  storeId from the URL
       SELECT 1 FROM memberships m
       JOIN role_permissions rp ON rp.role_id = m.role_id
       WHERE m.store_id = :storeId AND m.user_id = :userId AND rp.permission_key = 'store:settings'
       → no row: 403   · a row: put storeId in the request context (TenantDb uses it), continue
  3. Controller → service → TenantDb (RLS: this store only)
```

| Decision | Why |
|---|---|
| On a route: `@RequirePermission('store:settings')`, or `@RequireMembership()` when any member may call it | One visible line says who may call the route |
| The decorator also attaches the guard to that route (it runs after the global `AuthGuard`) | Order guaranteed: first "who are you", then "may you". Two global guards from different modules would run in an order that depends on module loading |
| Permission keys are one TypeScript list; a typo like `'prodcuts:write'` does not compile. A test checks the list equals the `permissions` table | Code and database cannot drift apart |
| Not a member, no such store, or missing permission → **the same 403** | Never tells a stranger whether a store exists |
| A store id that is not a UUID → 400 | A client bug, not a permission question |
| The check reads the database on every request (two primary-key lookups, well under 1 ms) | Removing someone works at once. Phase 2 caches it in Redis and clears the cache when a role changes |
| The guard **sets the store** in the request context; services never read the store from the URL themselves | The store that was checked is exactly the store RLS uses. No way to check store A and then query store B |

### Route scan, stricter (8.1)

The Step 7 test grows: every route that is not `@Public()` must have **exactly one** access rule:
`@RequirePermission`/`@RequireMembership` (store routes, path must contain `:storeId`),
`@RequirePlatformPermission` (admin routes), or `@SignedIn()` (routes for any signed-in person, like
`/me`). A new route without a rule fails the test, which tells its author to decide who may call it.

### `GET /me/stores` (8.2)

Uses the `app.user_id` policy from Step 4: with no store set, you see only your own memberships, in
every store. Answer per store: id, address (slug), name, role name, and its permission keys, so the
web app can hide buttons you cannot use (the API still checks every request).

**Added while building:** with no store set, `roles` and `role_permissions` showed nothing (only
`memberships` had a "your own rows" policy), so the role could not be read. Migration
`own_roles_read` adds two read-only policies: you may read **the role you hold** in each of your
stores, and its permissions. That is less than you already see inside the store (there, all its
roles). Response: `{ "stores": [...] }`, oldest membership first; an object so paging can be added
without breaking clients.

### The first Super Admin (8.3)

`pnpm seed:super-admin` asks for an email and a password (hidden while typing). For scripts and
servers without a keyboard it reads `SUPER_ADMIN_EMAIL` and `SUPER_ADMIN_PASSWORD` instead.

| Case | Result |
|---|---|
| No Super Admin yet, new email | Creates the user and makes them Super Admin |
| No Super Admin yet, the email already has an account | Asks for that account's password, then makes it Super Admin (no store is changed) |
| A Super Admin already exists | **Refuses.** Later admins are invited by a Super Admin (R16, Phase 1b) |

It runs the same code as the API (a Nest application without HTTP), as `app_user`, so every database
rule applies to it too.

**Added while building:** one password for both cases (a new account gets it; an existing account
must match it), so there is no second question. Two commands at the same moment are made to take
turns (a Postgres advisory lock), then check again, so there is never a second Super Admin. Exit
codes: 0 done, 1 failed, 2 a Super Admin already exists (a deploy script can tell "already done"
from "broken"). In production: `node dist/seed-super-admin.js`. The platform permission guard
moves to 8.4, where the first route uses it.

### Admin routes (8.4)

| Decision | Why |
|---|---|
| `@RequirePlatformPermission('stores:read')`: checks `platform_members` + `platform_role_permissions` | Same idea as store permissions, separate tables (Step 3) |
| `GET /admin/stores`: id, slug, name, currency, created date, member count; **50 per page, cursor-based** (`?after=<lastId>`) | Page 1000 costs the same as page 1, unlike `OFFSET`. UUIDv7 ids are already in time order |
| `GET /admin/stores/{storeId}`: sets the store in the context (like a merchant request), reads through RLS, and writes `audit_logs` **in the same transaction** | No look without a log line, and no bypass of RLS exists (Step 4, section 6) |
| A new `audit` module owns `audit_logs` and exports `AuditLog.record(tx, …)` | Module rule 2; Step 9 and later steps log other actions through it |

**Changed while building:**

| Plan said | Built | Why |
|---|---|---|
| The list shows a member count per store | The list has no member count; `GET /admin/stores/{storeId}` has it | Counting members of every store at once needs `memberships` across stores, which Row-Level Security hides on purpose (no bypass, Step 4 section 6). The detail route counts them inside the one store, through RLS |
| Only the one-store read is logged | Each list page is logged too (`admin.stores.list`) | Step 4: every admin access is logged |
| | List answer: `{ stores, nextCursor }`; a cursor that is not a UUID → 400 | Room to grow (8.2) |
| | Audit entries carry the request id in `metadata` | Links an entry to the API's log lines for that request |
| | Platform routes must be under `/admin`, and only they may be (route scan) | Easy to find, and later to rate-limit or restrict by network |

---

## Tests

Every row of `step-05-auth.md` section 6 that belongs here, plus:

- Staff without `store:settings` renames the store → 403. Owner → 200.
- Member of acme calls a bolt route → 403, the same answer as for a store that does not exist.
- Removed from the store, then calls with a still-valid access token → 403 at once.
- `GET /me/stores` shows only my stores, with the right role and permissions.
- Seed command: creates the first Super Admin; refuses the second time; never prints the password.
- Store Owner calls `/admin/...` → 403. Super Admin calls a store route (not a member) → 403.
- Admin reads a store → exactly one audit row; if writing the log failed, the read fails too.
- Paging: three pages of `GET /admin/stores` together list every store exactly once.
- Permission list in code equals the `permissions` table.
- Route scan: every locked route has exactly one access rule.

---

## Questions for you

1. Approve this plan, so I can start with **8.1 (store permissions)**?
2. Product question: when a Super Admin already exists, should the seed command **refuse** (recommended:
   more admins come through invitations in Phase 1b), or add another Super Admin?

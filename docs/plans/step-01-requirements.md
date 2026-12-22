# Step 1: Requirements for Phase 1

**Status:** approved (2026-12-22) with the recommended answers: Q1 fake "Pay" button that always
succeeds · Q2 guest checkout only · Q3 staff in Phase 1 · Q4 one currency per store, chosen at sign-up.

**Change approved (2026-12-22):** custom roles for stores and the platform
(R3 changed, R14–R16 added, actors and "Not in Phase 1" updated). Came up while designing the schema.

**What this decides:** what Phase 1 of StoreGrid does, written as user stories, and what it does
*not* do yet. No technology here. The schema (Step 3) and the API come from these stories, so every
table and endpoint can point back to a requirement (R1, R2 ...).

---

## Goal of Phase 1

The smallest **complete** commerce flow, multi-tenant from day one:

> A merchant signs up, creates a store, adds products, and a shopper buys one.
> The merchant sees the order. Two stores never see each other's data.

Everything "advanced" (Redis, queues, Kafka, search) comes in later phases, added **to this
working flow**. That way each later phase solves a real problem we can see, instead of a made-up one.

---

## Who uses it

| Actor | Who | Signs in? |
|---|---|---|
| **Merchant owner** | Created the store; full control | Yes |
| **Merchant staff** | Invited into a store with a role the store defines | Yes |
| **Platform staff** | Runs StoreGrid itself: Super Admin (seeded), later roles the Super Admin defines | Yes |
| **Shopper** | Buys from one store | No (guest checkout, see Q2) |

A person can be in several stores, and (rarely) also be platform staff. What they may do is decided by
their role in the store, or on the platform, for each request.

---

## User stories

Format: *As a … I want … so that …*, then what must be true for it to count as done.

### A. Account and store

**R1. Sign up and create a store**
As a new merchant, I want to sign up and create my store in one step, so that I can start selling.
- Email, password, store name, store address (`acme` → `acme.storegrid.local`).
- Store address is unique across the platform; email is unique.
- I become the store's **owner**.

**R2. Sign in / sign out**
As a merchant, I want to sign in with email and password.
- Wrong email and wrong password give the same error (no hint which one was wrong).
- Staying signed in works across page reloads, with sign-out.

**R3. Invite staff with a role**
As an owner, I want to invite people by email with a role, so that others can help run the store.
- Every store starts with **Owner** (everything, cannot be changed) and **Staff** (products and orders).
- The invite is a link that works once and expires after 7 days. The person signs up or signs in to accept.
- Phase 1 simplification: the link is printed in the API log instead of emailed (emails are Phase 2).
- A store always has at least one Owner.

**R4. One person, several stores**
As a merchant, I want to belong to more than one store and switch between them.
- After sign-in I choose a store if I have more than one.

**R14. Custom store roles**
As an owner, I want to create roles from a list of permissions (e.g. "Packer" = see and update orders),
so that each person gets only the access they need.
- Permissions are a fixed list; roles are made by the store.
- Nobody can create or assign a role with more permissions than they have themselves.
- A role still assigned to someone cannot be deleted.

**R15. Platform Super Admin (Phase 1a)**
As the StoreGrid operator, I want a Super Admin who can see every store and its data.
- The first Super Admin is created by a command on the server, never by sign-up.
- Admin pages are separate from store pages; being a Super Admin does not make you a store's Owner.
- Every admin access to a store's data is logged.

**R16. Platform roles and staff (Phase 1b)**
As a Super Admin, I want to create platform roles (e.g. "Support" = see stores only) and invite
platform staff with them.
- Same rules as R3 and R14. The platform always has at least one Super Admin.

### B. Catalog (merchant)

**R5. Manage products**
As a merchant, I want to create, edit, list and delete products.
- Title, description, store-unique URL name (`blue-mug`), status: **draft / active / archived**.
- Only **active** products are visible to shoppers.

**R6. Variants and prices**
As a merchant, I want a product to have variants (size, color) with their own SKU and price.
- Every product has at least one variant. A simple product = one variant.
- SKU unique within the store. Price in one currency per store (see Q4).

**R7. Stock**
As a merchant, I want to set how many of each variant I have.
- Shoppers cannot buy more than is in stock.

**R8. Edits don't overwrite each other**
As a merchant, if a colleague saved the same product while I was editing, I want to be told
instead of silently overwriting their change.

### C. Storefront (shopper)

**R9. Browse a store**
As a shopper, I want to see a store's active products, page by page, and open a product.
- Only that store's products. Out-of-stock variants are shown as unavailable.

**R10. Cart**
As a shopper, I want to add variants to a cart, change quantities, and remove them.
- The cart survives a page reload.
- Prices shown in the cart are the current prices.

**R11. Checkout**
As a shopper, I want to check out with my email and shipping address and pay.
- Payment in Phase 1: see Q1.
- Stock is taken at checkout. If two shoppers buy the last item at the same moment, exactly one succeeds (**no overselling**).
- Clicking "Pay" twice must not create two orders.
- I see an order confirmation with an order number.

### D. Orders (merchant)

**R12. See orders**
As a merchant, I want to see my store's orders, newest first, and open one.
- An order keeps the product title and price **as they were at purchase**, even if the product changes later.

**R13. Update order status**
As a merchant, I want to move an order through its life: **paid → shipped → delivered**, or **cancel** it.
- Only allowed moves (a delivered order cannot go back to paid).
- Cancelling puts the stock back.

---

## Must hold for every story (Phase 1 non-functional requirements)

| # | Requirement |
|---|---|
| N1 | **Tenant isolation:** a store can never read or change another store's data, even with a bug in a query |
| N2 | **Security basics:** passwords hashed, every input validated, every merchant and admin endpoint requires sign-in and the right permission |
| N3 | **Correctness under concurrency:** no overselling (R11), no lost updates (R8), no duplicate orders (R11) |
| N4 | **Tested:** each story has automated tests; N1 has its own tests |
| N5 | **Runs locally** with one command (Docker Compose) |

Performance and scale targets come in Phase 2+, when we add Redis and load tests.

---

## Not in Phase 1 (on purpose)

| Left out | Comes in | Why wait |
|---|---|---|
| Emails (order confirmation, invites) | Phase 2 (queues) | Sending email is the classic first background job. Invite links are logged until then |
| Caching | Phase 2 (Redis) | Add it when we can measure a slow page |
| Rate limiting | Phase 2 (Redis) | Same |
| Product search with typos/filters | Phase 3 (Elasticsearch) | A simple list is enough until then |
| Events between modules, Kafka | Phase 3 | Needs the working flow first |
| Merchant webhooks, public API keys | Phase 3 | |
| Real payment provider, refunds | Not planned | A fake payment teaches the same patterns (Q1) |
| Shopper accounts, order history for shoppers | Later, maybe | Guest checkout covers the flow (Q2) |
| Categories, images, discounts, taxes, shipping rates | Later, maybe | Not needed to learn the system design |
| Platform admin: suspending stores, billing, reports | Later | Phase 1 admin can see stores and manage platform staff (R15, R16) |
| Dedicated database per store | Phase 4 | Phase 1 code is written so it can be added (agreed earlier) |

---

## Screens this implies (for the frontend plan later)

- **Merchant dashboard:** sign up, sign in, store switcher, products list + edit, orders list + detail, staff list + invite, roles editor, accept-invite page.
- **Admin console:** stores list + store detail (1a); platform roles and staff (1b).
- **Storefront:** product list, product page, cart, checkout, order confirmation.

---

## Questions for you

**Q1. Payment in Phase 1.** Options:
- **A. Fake "Pay" button that always succeeds** (recommended): simplest; the order is paid at checkout.
- B. Fake payment that sometimes fails or is slow: teaches failure handling and retries, but that fits Phase 3 better (sagas).
- C. Cash on delivery: no payment step at all.

**Q2. Shoppers:** guest checkout only (recommended), or shopper accounts too?

**Q3. Staff (R3):** keep staff in Phase 1 (recommended: roles are a core multi-tenant concept), or owner-only for now?

**Q4. Currency:** one currency per store, chosen at sign-up (recommended), or one fixed currency (USD) for everything?

**Q5.** Any story you want to add, remove, or move to a later phase?

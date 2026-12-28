# Step 11: Storefront (browse a store, cart)

**Status:** built (11.1 to 11.3, 2026-12-28), waiting for review. Approved 2026-12-26. Technical choices made by Claude at the user's request
(scalable, robust, production grade); the product answer is at the end.

**What this builds:** the shopper side (R9, R10). Anyone, without signing in, opens a store by its
URL name, sees its **active** products page by page, opens a product, and keeps a cart that
survives a reload and always shows current prices. The tables exist since Step 3; **one small
database change** (the cart id, see "The cart is its own key").

**Not in this step:**

| Left out | When | Why |
|---|---|---|
| Checkout, orders, taking stock (R11) | Step 12 | The hardest part (no overselling, no double orders) gets its own step |
| The storefront website (Next.js) | The frontend steps | This step builds the API it will call |
| Caching store pages | Phase 2 (Redis) | Add it when we can measure a slow page; the routes are shaped for it (public, the store in the URL) |
| Rate limiting (e.g. a bot creating carts) | Phase 2 (Redis) | Accepted until then; carts hold no personal data |
| Cleaning up abandoned carts | Phase 2 (BullMQ job) | The classic scheduled job; `updated_at` is there for it |
| Search, categories, images | Phase 3 / later | Not in the Phase 1 requirements |

---

## In simple words

1. **The store comes from the address.** `GET /storefront/acme/products`: the API looks up the
   store whose URL name is `acme`, then works inside that store exactly as the dashboard does
   (Row-Level Security included). No sign-in: these routes are `@Public()`.
2. **Shoppers see only `active` products.** Drafts and archived products answer 404, as if they
   did not exist. Exact stock numbers stay private: a variant is shown as available or sold out.
3. **A cart is created with its first item**, like a product with its first variant. Just looking
   around creates nothing. The answer contains the cart id; the website keeps it (a cookie), and
   that id *is* the shopper's access to the cart.
4. **The cart stores only "which variant, how many".** Titles and prices are read fresh each time,
   so the cart always shows current prices (R10). The price is copied only at checkout (Step 12).
5. **"Add to cart" twice adds 2**, in one database statement, so two clicks at once both count
   (the same idea as stock in Step 10).

---

## The pieces, in order

| # | Piece | Endpoints | You can run and see |
|---|---|---|---|
| 11.1 | **Browse** (R9) | `GET /storefront/{storeSlug}` · `GET /storefront/{storeSlug}/products` · `GET /storefront/{storeSlug}/products/{productSlug}` | Open acme, see its active mug but not its draft; a sold-out variant says so |
| 11.2 | **Cart: create, read, add** (R10) | `POST /storefront/{storeSlug}/carts` · `GET …/carts/{cartId}` · `POST …/carts/{cartId}/items` | Add a mug, reload, it is still there; add it again, quantity 2 |
| 11.3 | **Cart: change and remove** (R10) | `PATCH`, `DELETE …/carts/{cartId}/items/{variantId}` | Set quantity 5, remove it; archive the product and the cart line says "unavailable" |

---

## Who may call what

Every route here is **public** (`@Public()`, added to the route scan's `PUBLIC_ROUTES`). What
protects the data instead:

| What | Protected by |
|---|---|
| One store's products and carts | The store from the URL name + Row-Level Security (as since Step 4) |
| Drafts and archived products | The storefront queries ask for `status = active` only |
| Someone else's cart | The cart id is a random, unguessable key (below) |
| Changing products, prices or stock | Not possible here: no storefront route writes to products |

---

## Decisions

### How a request finds its store

As Step 4 decided: the URL name is in the path, and `stores` has no RLS (name, URL name and
currency are public anyway). In plain Express, every storefront route does this, visibly, in its
service (no hidden guard):

```js
const store = await stores.findBySlug(req.params.storeSlug);   // 404 "Store not found."
await db.inStore(store.id, (tx) => ...);                        // RLS: only acme's rows
```

| Decision | Why |
|---|---|
| An unknown URL name → **404** "Store not found." | Nothing to show |
| `GET /storefront/{storeSlug}` answers `{ name, slug, currency }` | The website needs the name for the header and the currency to show prices |

### Browsing (R9)

| Decision | Why |
|---|---|
| Product list: active only, newest first, **24 per page**, `?after=` / `nextCursor` | The same cursor paging as Step 10 (UUIDv7 id); 24 fills a grid of 2, 3, 4 or 6 columns |
| Each row: `title`, `slug`, `minPriceCents`, `maxPriceCents`, `available` (some variant in stock) | Enough for a product card ("from $12.99", "Sold out") |
| A product is opened by its **URL name**: `/storefront/acme/products/blue-mug` | Readable links, good for search engines (that is what the slug is for) |
| Product page: `title`, `description`, variants `{ id, title, priceCents, available }` | No SKU (internal), no stock numbers (answer 1: competitors cannot read your stock) |
| A draft or archived product → **404** "Product not found." | For shoppers it does not exist; a 403 would tell them it does |

The catalog module owns these reads (module rule 2): a new `storefront-products.controller.ts`
in `catalog/api`, with its own small service.

### The cart is its own key

The website sends the cart id with every request, and whoever knows it can see and change that
cart. So the id must be **impossible to guess**.

| Option | Good | Bad |
|---|---|---|
| UUIDv7 (our usual id) | No change | It starts with the time it was made; only 62 of its 128 bits are random. RFC 9562 says not to use UUIDs as secrets; v7 is the worst case |
| **UUIDv4 for carts (recommended)** | 122 random bits: as hard to guess as a password of 20 random letters. One-line migration (`DEFAULT gen_random_uuid()`) | An exception to "IDs are UUIDv7" |
| A separate secret token, stored hashed (like invite links) | Safe even if the database leaks | A new column and hashing for a cart, which holds no personal data |

UUIDv7 is for rows we **sort and page** (products, orders): its time prefix keeps them in order.
Carts are never listed, so they lose nothing. `CLAUDE.md`'s convention becomes "UUIDv7, except
ids that act as a key (carts: UUIDv4)". A cart id from another store → 404, like an unknown one.

### The cart (R10)

| Decision | Why |
|---|---|
| `POST /storefront/acme/carts` `{ variantId, quantity }` → **201** with the cart | A cart is born with its first item: visits and bots create no empty carts |
| `POST …/carts/{cartId}/items` `{ variantId, quantity }` **adds**: an item already in the cart gets `quantity + n` | "Add to cart" means add. One statement (`INSERT … ON CONFLICT DO UPDATE SET quantity = cart_items.quantity + n`), so two clicks at once both count |
| `PATCH …/items/{variantId}` `{ quantity }` **sets**; `DELETE …/items/{variantId}` removes | The cart page's "quantity" box and "remove" button. Setting the same number twice is harmless |
| Every cart route answers with **the whole cart** | The website just redraws it |
| Quantity 1–99 per line, at most 50 lines → 400 / 409 | Keeps one cart from becoming a bot's playground |
| Only active products, in stock, can be added → **409** "This product is not available." | Nothing that cannot be bought goes in |
| More than in stock → **409** "Only 3 available." | A friendly check; the real guard is checkout (Step 12), because stock can change after this |
| Adding updates the cart's `updated_at` | For the cleanup job later |

**A cart, as the API answers it:**

```json
{
  "id": "4f1c…", "currency": "USD",
  "items": [
    { "variantId": "…", "productTitle": "Blue Mug", "productSlug": "blue-mug",
      "variantTitle": "Default", "priceCents": 1299, "quantity": 2,
      "lineTotalCents": 2598, "status": "ok" }
  ],
  "totalCents": 2598
}
```

Prices change, products get archived, stock sells out: the cart shows this instead of hiding it.
Each line has a `status`:

| `status` | When | In the total? |
|---|---|---|
| `ok` | Active, and enough in stock | Yes |
| `not_enough_stock` | Active, but fewer in stock than the quantity | Yes (checkout will refuse it until the quantity is lowered) |
| `unavailable` | The product is now a draft or archived | No |

A **deleted** variant leaves the cart by itself (`cart_items → variant` is CASCADE, Step 3).

### Where the code goes

```
modules/stores    + findBySlug(slug) in StoresService (already exported), + GET /storefront/{slug}
modules/catalog   + api/storefront-products.controller.ts, application/storefront-products.service.ts
                  + exports CartCatalogService: "these variants: title, price, stock, active?"
modules/cart      new: owns carts and cart_items
  api/            carts.controller.ts, cart.schemas.ts
  application/    carts.service.ts
  infrastructure/ carts.repository.ts
```

The cart never queries products itself (module rule 2): it asks the catalog's exported
`CartCatalogService`, inside its own transaction (the "building block takes `tx`" pattern of
Step 9). Imports: `cart → catalog, stores`; `catalog → access, stores`. No cycles.

---

## Tests

- Browse: an unknown store → 404; only active products are listed and can be opened (a draft and
  an archived one → 404); newest first, pages of 24; `available` is false for a sold-out variant;
  no SKU or stock number in any answer; a product of bolt through acme's URL → 404.
- Cart: created with its first item; read after "a reload" (a new request with the id); adding the
  same variant again adds; **10 adds of 1 at the same moment → quantity 10**; set and remove;
  quantity 0, 100 or a 51st line → 400/409; a draft, a sold-out variant or more than in stock →
  409; prices are current (change the price in the dashboard, read the cart); an archived product
  → `unavailable` and out of the total; a deleted variant disappears.
- Isolation: acme's cart id through bolt's URL → 404; bolt's variant into acme's cart → 409/404.
- The route scan: every new route is public and listed.
- Migration: new carts get version-4 ids.

---

## Answers (2026-12-26)

1. **Stock numbers for shoppers:** only "available" or "sold out", so competitors cannot read a
   store's stock. The cart still says "Only 3 available." when asked for more than is in stock.
2. **Approved;** start with 11.1.

## Decided while building

**11.1**
- **A URL name that breaks the slug rules is a 404, not a 400** (`/storefront/not a slug!`). It
  cannot exist, so it gets the same answer as any other store or product that does not exist.
  Store and product URL names are lowercased first: `/storefront/ACME-Shop` opens `acme-shop`.
- A card's `available` is "the product's total stock > 0", from the list's existing summary
  query: no extra query, and the number itself is never sent.

**11.2**
- **Changing a cart locks its row first** (`UPDATE carts SET updated_at = now()`, which also
  marks it as used for the cleanup job). Two adds to one cart then run one after the other, so
  the checks (stock, 99, 50 lines) see each other's result. Without it, ten adds at once with room
  for four more could all pass the check. The add itself is one `INSERT … ON CONFLICT`.
- An unknown variant, or another store's, → **404** "Product not found."; a draft, archived or
  sold-out one → **409** "This product is not available."
- `quantity` defaults to 1. A cart line has no "added at", so lines are sorted by product title,
  then variant title.
- `POST …/items` answers **200** (the cart existed); creating a cart answers **201**.
- The line status and total are a small pure function, `cart/domain/cart-line.ts`, with a unit test.

**11.3**
- **Setting a quantity checks "no more than in stock now"**, nothing else. Lowering is how a
  shopper fixes a `not_enough_stock` line, so it is allowed whenever the new number fits.
- A line whose product became **unavailable can only be removed**: changing it → 409.
- Quantity 0 → 400 (remove the line instead). A variant that is not in the cart → 404
  "This item is not in the cart."; an unknown cart → 404 "Cart not found."
- Both lock the cart first, like adding. Removing answers **200** with the cart, not 204.
- **Removing the last line leaves an empty cart**, which keeps its id and can be filled again.
